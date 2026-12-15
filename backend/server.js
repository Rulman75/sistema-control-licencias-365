const fs = require('fs');
const zlib = require('zlib');
const express = require('express');
const cors = require('cors');
const path = require('path');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const XLSX = require('xlsx');
require('dotenv').config({ path: path.join(__dirname, '.env'), override: true });

const {
  initDatabase,
  getFullState,
  invalidateStateCache,
  getStateVersion,
  readLocalStore,
  writeLocalStore,
  getDbStatus,
  getPool,
  isPgAvailable
} = require('./db');
const {
  parseWorkbookToNormalizedUsers,
  bulkImportNormalizedUsers,
  isExportedNominaWorkbook,
  bulkUpdateFromExportedNomina
} = require('./excelParser');
const {
  getSyncConfig,
  saveSyncConfig,
  getSyncHistory,
  testGraphConnection,
  runMicrosoft365Sync,
  startAutoSyncScheduler,
  sendGraphMailWithAttachment
} = require('./graphSync');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

const PORT = Number(process.env.PORT || 3008);
const JWT_SECRET = process.env.JWT_SECRET || 'cmds_m365_licencias_jwt_secret_key_2026_prod_9f8e7d6c5b4a3';
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '8h';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 }
});

app.use(cors());
app.use(express.json({ limit: '10mb' }));

// Cabeceras de Seguridad HTTP Hardening (Exposición a Internet / OWASP)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  );
  if (req.path.startsWith('/api')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }
  next();
});

// ============================================================================
// LIMITADORES DE TASA POR IP (RATE LIMITING ANTI-FUERZA BRUTA Y ANTI-DOS)
// ============================================================================
const loginRateMap = new Map();
const apiRateMap = new Map();

function createIpRateLimiter(storeMap, windowMs, maxRequests, errorMessage) {
  return (req, res, next) => {
    const ip = String(req.headers['x-forwarded-for'] || req.ip || req.socket.remoteAddress || '127.0.0.1')
      .split(',')[0]
      .trim();
    const now = Date.now();
    let entry = storeMap.get(ip);
    if (!entry || now > entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      storeMap.set(ip, entry);
    }
    entry.count += 1;
    res.setHeader('X-RateLimit-Limit', String(maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, maxRequests - entry.count)));

    if (entry.count > maxRequests) {
      const retrySecs = Math.ceil((entry.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retrySecs));
      return res.status(429).json({ error: errorMessage });
    }
    next();
  };
}

// Limpieza periódica de tablas de Rate Limit cada 10 minutos
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of loginRateMap.entries()) {
    if (now > v.resetAt) loginRateMap.delete(k);
  }
  for (const [k, v] of apiRateMap.entries()) {
    if (now > v.resetAt) apiRateMap.delete(k);
  }
}, 10 * 60 * 1000).unref();

const loginIpLimiter = createIpRateLimiter(
  loginRateMap,
  15 * 60 * 1000,
  15,
  'Demasiados intentos de autenticación desde esta dirección IP. Por seguridad, espere 15 minutos antes de reintentar.'
);

const apiIpLimiter = createIpRateLimiter(
  apiRateMap,
  60 * 1000,
  300,
  'Límite de solicitudes por minuto excedido desde su dirección IP. Intente nuevamente en unos segundos.'
);

app.use('/api', apiIpLimiter, (req, res, next) => {
  if (req.method !== 'GET') {
    invalidateStateCache();
    res.on('finish', () => invalidateStateCache());
  }
  next();
});

// ============================================================================
// UTILIDADES DE SEGURIDAD Y CONTRASEÑAS FUERTES
// ============================================================================
function validateStrongPassword(password) {
  if (!password || typeof password !== 'string') {
    return { valid: false, message: 'Debe ingresar una contraseña.' };
  }
  if (password.length < 10) {
    return { valid: false, message: 'La contraseña debe tener al menos 10 caracteres.' };
  }
  if (!/[A-Z]/.test(password)) {
    return { valid: false, message: 'La contraseña debe incluir al menos una letra mayúscula (A-Z).' };
  }
  if (!/[a-z]/.test(password)) {
    return { valid: false, message: 'La contraseña debe incluir al menos una letra minúscula (a-z).' };
  }
  if (!/[0-9]/.test(password)) {
    return { valid: false, message: 'La contraseña debe incluir al menos un número (0-9).' };
  }
  if (!/[!@#$%^&*._\-+=?]/.test(password)) {
    return { valid: false, message: 'La contraseña debe incluir al menos un carácter especial (!@#$%^&*._-+=?).' };
  }
  return { valid: true };
}

function generateStrongPassword(length = 12) {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%&*+=';
  const all = upper + lower + digits + symbols;

  const chars = [
    upper[crypto.randomInt(0, upper.length)],
    upper[crypto.randomInt(0, upper.length)],
    lower[crypto.randomInt(0, lower.length)],
    lower[crypto.randomInt(0, lower.length)],
    digits[crypto.randomInt(0, digits.length)],
    digits[crypto.randomInt(0, digits.length)],
    symbols[crypto.randomInt(0, symbols.length)],
    symbols[crypto.randomInt(0, symbols.length)]
  ];

  while (chars.length < length) {
    chars.push(all[crypto.randomInt(0, all.length)]);
  }

  // Mezclar con Fisher-Yates criptográfico
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

async function registrarAuditoria(username, accion, ip, exito, detalle) {
  const now = new Date().toISOString();
  const pool = getPool();
  if (isPgAvailable() && pool) {
    try {
      await pool.query(
        `INSERT INTO auditoria_accesos (username, accion, ip, exito, detalle, fecha)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [username, accion, ip || '127.0.0.1', exito, detalle, now]
      );
      return;
    } catch (e) {
      console.warn('[AUDITORIA] Error insertando en PG:', e.message);
    }
  }
  const store = readLocalStore();
  const nextId = store.auditoria_accesos.reduce((max, x) => Math.max(max, x.id || 0), 0) + 1;
  store.auditoria_accesos.unshift({
    id: nextId,
    username,
    accion,
    ip: ip || '127.0.0.1',
    exito,
    detalle,
    fecha: now
  });
  writeLocalStore(store);
}

// ============================================================================
// MIDDLEWARES DE AUTENTICACIÓN Y CONTROL DE PERMISOS (RBAC + SECTOR)
// ============================================================================
async function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'No autenticado. Inicie sesión para continuar.' });
  }
  const token = authHeader.slice(7);
  try {
    const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    const state = await getFullState();
    const dbUser = state.usuarios_sistema.find(u => u.id === decoded.id);
    if (!dbUser || !dbUser.activo) {
      return res.status(401).json({ error: 'Su cuenta ha sido desactivada o ya no existe.' });
    }
    req.user = {
      id: dbUser.id,
      username: dbUser.username,
      nombre_completo: dbUser.nombre_completo,
      email: dbUser.email,
      cargo: dbUser.cargo,
      rol_acceso: dbUser.rol_acceso, // ADMIN_SISTEMA | GESTOR | VISUALIZADOR
      ambito: dbUser.ambito, // GLOBAL | ADMINISTRACION | EDUCACION | SALUD
      debe_cambiar_clave: Boolean(dbUser.debe_cambiar_clave)
    };
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Sesión expirada o token inválido. Inicie sesión nuevamente.' });
  }
}

function requireWriteAccess(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'No autenticado.' });
  }
  if (req.user.rol_acceso === 'VISUALIZADOR') {
    return res.status(403).json({
      error: 'Acceso denegado: Su perfil es de Solo Visualización y no está autorizado para asignar licencias ni modificar registros.'
    });
  }
  next();
}

function requireSystemAdmin(req, res, next) {
  if (!req.user || req.user.rol_acceso !== 'ADMIN_SISTEMA') {
    return res.status(403).json({
      error: 'Acceso restringido: Solo los Administradores del Sistema pueden realizar esta acción.'
    });
  }
  next();
}

function canManageSector(user, sectorDominio) {
  if (!user) return false;
  if (user.rol_acceso === 'ADMIN_SISTEMA') return true;
  if (user.rol_acceso === 'VISUALIZADOR') return false;
  if (user.ambito === 'GLOBAL') return true;
  return user.ambito === sectorDominio;
}

// ============================================================================
// ENDPOINTS DE AUTENTICACIÓN Y GESTIÓN DE SESIÓN (/api/auth/*)
// ============================================================================
app.post('/api/auth/login', loginIpLimiter, async (req, res) => {
  try {
    const { username, password } = req.body;
    const ip = String(req.headers['x-forwarded-for'] || req.ip || req.socket.remoteAddress || '127.0.0.1')
      .split(',')[0]
      .trim();
    if (!username || !password) {
      return res.status(400).json({ error: 'Ingrese usuario y contraseña.' });
    }

    const cleanUser = String(username).trim().toLowerCase();
    const state = await getFullState();
    const user = state.usuarios_sistema.find(
      u =>
        u.username.toLowerCase() === cleanUser ||
        (u.email && u.email.toLowerCase() === cleanUser) ||
        (cleanUser === 'rhormaza' && u.username.toLowerCase() === 'rhormazabal@cmds.cl')
    );

    if (!user) {
      await registrarAuditoria(cleanUser, 'LOGIN_FALLIDO', ip, false, 'Usuario inexistente');
      return res.status(401).json({ error: 'Credenciales inválidas. Verifique su usuario y contraseña.' });
    }

    if (!user.activo) {
      await registrarAuditoria(user.username, 'LOGIN_RECHAZADO_INACTIVO', ip, false, 'Cuenta deshabilitada por el administrador');
      return res.status(403).json({ error: 'Su cuenta se encuentra deshabilitada. Contacte al Administrador del Sistema.' });
    }

    // Verificar bloqueo anti-fuerza bruta
    if (user.bloqueado_hasta && new Date(user.bloqueado_hasta) > new Date()) {
      const minsLeft = Math.ceil((new Date(user.bloqueado_hasta).getTime() - Date.now()) / 60000);
      await registrarAuditoria(user.username, 'LOGIN_CUENTA_BLOQUEADA', ip, false, `Intento durante bloqueo activo (${minsLeft} min restantes)`);
      return res.status(429).json({
        error: `Cuenta bloqueada temporalmente por múltiples intentos fallidos. Intente nuevamente en ${minsLeft} minuto(s) o solicite desbloqueo al Administrador.`
      });
    }

    const rawPass = String(password);
    const trimmedPass = rawPass.trim();
    let passwordMatch =
      (await bcrypt.compare(rawPass, user.password_hash)) ||
      (await bcrypt.compare(trimmedPass, user.password_hash));

    const pool = getPool();

    if (!passwordMatch) {
      const nuevosIntentos = (Number(user.intentos_fallidos) || 0) + 1;
      const seBloquea = nuevosIntentos >= 5;
      const bloqueadoHasta = seBloquea ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;

      if (isPgAvailable() && pool) {
        await pool.query(
          `UPDATE usuarios_sistema SET intentos_fallidos = $1, bloqueado_hasta = $2 WHERE id = $3`,
          [nuevosIntentos, bloqueadoHasta, user.id]
        );
      } else {
        const store = readLocalStore();
        const target = store.usuarios_sistema.find(u => u.id === user.id);
        if (target) {
          target.intentos_fallidos = nuevosIntentos;
          target.bloqueado_hasta = bloqueadoHasta;
          writeLocalStore(store);
        }
      }

      const restantes = Math.max(0, 5 - nuevosIntentos);
      await registrarAuditoria(
        user.username,
        seBloquea ? 'CUENTA_BLOQUEADA_FUERZA_BRUTA' : 'LOGIN_FALLIDO',
        ip,
        false,
        seBloquea ? 'Bloqueada por 15 minutos tras 5 intentos fallidos' : `Contraseña incorrecta (Intento ${nuevosIntentos}/5)`
      );

      return res.status(401).json({
        error: seBloquea
          ? 'Ha superado los 5 intentos permitidos. Su cuenta ha sido bloqueada preventivamente por 15 minutos.'
          : `Contraseña incorrecta. Le quedan ${restantes} intento(s) antes del bloqueo temporal.`
      });
    }

    // Login exitoso: limpiar intentos fallidos y registrar fecha de último acceso
    const nowIso = new Date().toISOString();
    if (isPgAvailable() && pool) {
      await pool.query(
        `UPDATE usuarios_sistema SET intentos_fallidos = 0, bloqueado_hasta = NULL, ultimo_acceso = $1 WHERE id = $2`,
        [nowIso, user.id]
      );
    } else {
      const store = readLocalStore();
      const target = store.usuarios_sistema.find(u => u.id === user.id);
      if (target) {
        target.intentos_fallidos = 0;
        target.bloqueado_hasta = null;
        target.ultimo_acceso = nowIso;
        writeLocalStore(store);
      }
    }

    await registrarAuditoria(user.username, 'LOGIN_EXITOSO', ip, true, `Ingreso con perfil ${user.ambito} (${user.rol_acceso})`);

    const userPayload = {
      id: user.id,
      username: user.username,
      nombre_completo: user.nombre_completo,
      email: user.email,
      cargo: user.cargo,
      rol_acceso: user.rol_acceso,
      ambito: user.ambito,
      establecimiento_id: user.establecimiento_id || null,
      debe_cambiar_clave: Boolean(user.debe_cambiar_clave)
    };

    const token = jwt.sign(userPayload, JWT_SECRET, { algorithm: 'HS256', expiresIn: JWT_EXPIRES_IN });
    return res.json({
      status: 'ok',
      token,
      user: userPayload,
      dbStatus: getDbStatus()
    });
  } catch (err) {
    console.error('[AUTH LOGIN ERROR]:', err);
    return res.status(500).json({ error: 'Error interno al procesar inicio de sesión.' });
  }
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  res.json({
    user: req.user,
    dbStatus: getDbStatus()
  });
});

app.post('/api/auth/cambiar-clave', requireAuth, async (req, res) => {
  try {
    const { passwordActual, nuevaPassword } = req.body;
    const ip = String(req.headers['x-forwarded-for'] || req.ip || req.socket.remoteAddress || '127.0.0.1')
      .split(',')[0]
      .trim();

    if (!passwordActual || !nuevaPassword) {
      return res.status(400).json({ error: 'Debe ingresar su contraseña actual y la nueva contraseña.' });
    }

    const validation = validateStrongPassword(nuevaPassword);
    if (!validation.valid) {
      return res.status(400).json({ error: validation.message });
    }

    if (passwordActual === nuevaPassword) {
      return res.status(400).json({ error: 'La nueva contraseña debe ser diferente a la contraseña actual.' });
    }

    const state = await getFullState();
    const dbUser = state.usuarios_sistema.find(u => u.id === req.user.id);
    if (!dbUser) {
      return res.status(404).json({ error: 'Usuario no encontrado.' });
    }

    const trimmedCurrent = String(passwordActual).trim();
    const validCurrent =
      (await bcrypt.compare(String(passwordActual), dbUser.password_hash)) ||
      (await bcrypt.compare(trimmedCurrent, dbUser.password_hash));
    if (!validCurrent) {
      return res.status(400).json({ error: 'La contraseña actual ingresada no es correcta.' });
    }

    const newHash = await bcrypt.hash(String(nuevaPassword), 12);
    const pool = getPool();

    if (isPgAvailable() && pool) {
      await pool.query(
        `UPDATE usuarios_sistema SET password_hash = $1, debe_cambiar_clave = FALSE WHERE id = $2`,
        [newHash, dbUser.id]
      );
    } else {
      const store = readLocalStore();
      const target = store.usuarios_sistema.find(u => u.id === dbUser.id);
      if (target) {
        target.password_hash = newHash;
        target.debe_cambiar_clave = false;
        writeLocalStore(store);
      }
    }

    await registrarAuditoria(dbUser.username, 'CAMBIO_CLAVE_PROPIA', ip, true, 'Usuario actualizó su contraseña personal');

    const updatedPayload = {
      ...req.user,
      debe_cambiar_clave: false
    };
    const newToken = jwt.sign(updatedPayload, JWT_SECRET, { algorithm: 'HS256', expiresIn: JWT_EXPIRES_IN });

    res.json({
      status: 'ok',
      message: 'Contraseña actualizada exitosamente.',
      token: newToken,
      user: updatedPayload
    });
  } catch (err) {
    console.error('[CAMBIAR CLAVE ERROR]:', err);
    res.status(500).json({ error: 'Error al actualizar la contraseña.' });
  }
});

// ============================================================================
// AISLAMIENTO POR PERFIL SECTORIAL (SALUD / EDUCACION / ADMINISTRACION)
// ============================================================================
function getRestrictedSector(user) {
  if (!user || user.rol_acceso === 'ADMIN_SISTEMA') return null;
  const amb = String(user.ambito || 'GLOBAL').toUpperCase();
  return amb === 'GLOBAL' ? null : amb;
}

function getScopedState(state, user) {
  const sector = getRestrictedSector(user);
  if (!sector) return state;

  const dominios = (state.dominios || []).filter(d => String(d.sector || '').toUpperCase() === sector);
  const allowedDomIds = new Set(dominios.map(d => d.id));
  const allowedDomNames = new Set(dominios.map(d => String(d.dominio || '').toLowerCase()));

  const cupos_licencia = (state.cupos_licencia || []).filter(c => allowedDomIds.has(c.dominio_id));
  const allowedCupoIds = new Set(cupos_licencia.map(c => c.id));
  const allowedTipoIds = new Set(cupos_licencia.map(c => c.tipo_licencia_id));
  const tipos_licencia = (state.tipos_licencia || []).filter(t => allowedTipoIds.has(t.id));
  const establecimientos = (state.establecimientos || []).filter(e => String(e.sector || '').toUpperCase() === sector);

  const usuarios_m365 = (state.usuarios_m365 || []).filter(u => allowedDomIds.has(u.dominio_id));
  const allowedUserIds = new Set(usuarios_m365.map(u => u.id));
  const asignaciones_licencia = (state.asignaciones_licencia || []).filter(
    a => allowedCupoIds.has(a.cupo_licencia_id) || allowedUserIds.has(a.usuario_id)
  );
  const movimientos_licencia = (state.movimientos_licencia || []).filter(
    m => allowedDomNames.has(String(m.dominio_nombre || '').toLowerCase())
  );

  return {
    ...state,
    dominios,
    tipos_licencia,
    cupos_licencia,
    establecimientos,
    usuarios_m365,
    asignaciones_licencia,
    movimientos_licencia
  };
}

// ============================================================================
// ENDPOINT DE DASHBOARD Y ANALÍTICA GLOBAL (/api/dashboard)
// ============================================================================
app.get('/api/dashboard', requireAuth, async (req, res) => {
  try {
    const rawState = await getFullState();
    const state = getScopedState(rawState, req.user);
    const {
      dominios,
      tipos_licencia,
      cupos_licencia,
      establecimientos,
      usuarios_m365,
      asignaciones_licencia,
      movimientos_licencia
    } = state;

    const userByIdForDash = new Map(usuarios_m365.map(u => [u.id, u]));

    // Enriquecer pools de licencias
    const poolsEnriquecidos = cupos_licencia.map(c => {
      const dom = dominios.find(d => d.id === c.dominio_id) || {};
      const tipo = tipos_licencia.find(t => t.id === c.tipo_licencia_id) || {};
      const asigsPool = asignaciones_licencia.filter(
        a => a.cupo_licencia_id === c.id && a.estado === 'ACTIVA'
      );
      const asignadas = asigsPool.length;
      const disponibles = Math.max(0, c.total_licencias - asignadas);
      const pctUso = c.total_licencias > 0 ? Number(((asignadas / c.total_licencias) * 100).toFixed(2)) : 0;

      let asignadasMaquinas = 0;
      let asignadasEstudiantes = 0;
      let asignadasFuncionarios = 0;
      for (const a of asigsPool) {
        const u = userByIdForDash.get(a.usuario_id);
        if (!u) continue;
        if (u.tipo_cuenta === 'MAQUINA' || u.tipo_usuario === 'MAQUINA') {
          asignadasMaquinas++;
        } else if (u.tipo_usuario === 'ESTUDIANTE') {
          asignadasEstudiantes++;
        } else {
          asignadasFuncionarios++;
        }
      }

      return {
        ...c,
        dominio: dom.dominio,
        dominio_nombre: dom.nombre,
        sector: dom.sector,
        codigo_sku: tipo.codigo_sku,
        sku_microsoft: tipo.sku_microsoft,
        licencia_nombre: tipo.nombre,
        categoria: tipo.categoria,
        incluye_apps: tipo.incluye_apps,
        incluye_teams: tipo.incluye_teams,
        color_hex: tipo.color_hex,
        licencias_asignadas: asignadas,
        licencias_disponibles: disponibles,
        porcentaje_uso: pctUso,
        asignadas_maquinas: asignadasMaquinas,
        asignadas_estudiantes: asignadasEstudiantes,
        asignadas_funcionarios: asignadasFuncionarios,
        asignadas_personas: asignadasEstudiantes + asignadasFuncionarios
      };
    });

    // Totales Globales (Tenant Completo vs Solo Funcionarios)
    const poolsFuncionarios = poolsEnriquecidos.filter(p => p.categoria === 'FUNCIONARIO');
    const poolsEstudiantes = poolsEnriquecidos.filter(p => p.categoria === 'ESTUDIANTE');

    const totalTenant = poolsEnriquecidos.reduce((s, p) => s + p.total_licencias, 0);
    const asignadasTenant = poolsEnriquecidos.reduce((s, p) => s + p.licencias_asignadas, 0);
    const disponiblesTenant = Math.max(0, totalTenant - asignadasTenant);

    const totalFuncionarios = poolsFuncionarios.reduce((s, p) => s + p.total_licencias, 0);
    const asignadasFuncionarios = poolsFuncionarios.reduce((s, p) => s + p.licencias_asignadas, 0);
    const disponiblesFuncionarios = Math.max(0, totalFuncionarios - asignadasFuncionarios);

    const totalEstudiantes = poolsEstudiantes.reduce((s, p) => s + p.total_licencias, 0);
    const asignadasEstudiantes = poolsEstudiantes.reduce((s, p) => s + p.licencias_asignadas, 0);
    const disponiblesEstudiantes = Math.max(0, totalEstudiantes - asignadasEstudiantes);

    // Resumen por Dominio
    const resumenPorDominio = dominios.map(d => {
      const poolsDom = poolsEnriquecidos.filter(p => p.dominio_id === d.id);
      const poolsFuncDom = poolsDom.filter(p => p.categoria === 'FUNCIONARIO');
      const usuariosDom = usuarios_m365.filter(u => u.dominio_id === d.id);
      const usuariosActivosDom = usuariosDom.filter(u => u.estado_cuenta === 'ACTIVO');

      const totalDom = poolsDom.reduce((s, p) => s + p.total_licencias, 0);
      const asigDom = poolsDom.reduce((s, p) => s + p.licencias_asignadas, 0);
      const dispDom = Math.max(0, totalDom - asigDom);

      const totalFuncDom = poolsFuncDom.reduce((s, p) => s + p.total_licencias, 0);
      const asigFuncDom = poolsFuncDom.reduce((s, p) => s + p.licencias_asignadas, 0);
      const dispFuncDom = Math.max(0, totalFuncDom - asigFuncDom);

      return {
        ...d,
        total_licencias: totalDom,
        licencias_asignadas: asigDom,
        licencias_disponibles: dispDom,
        porcentaje_uso: totalDom > 0 ? Number(((asigDom / totalDom) * 100).toFixed(2)) : 0,
        total_funcionarios: totalFuncDom,
        asignadas_funcionarios: asigFuncDom,
        disponibles_funcionarios: dispFuncDom,
        porcentaje_uso_funcionarios: totalFuncDom > 0 ? Number(((asigFuncDom / totalFuncDom) * 100).toFixed(2)) : 0,
        usuarios_registrados: usuariosDom.length,
        usuarios_activos: usuariosActivosDom.length,
        pools: poolsDom
      };
    });

    // Resumen por Tipo de Licencia
    const resumenPorTipoLicencia = tipos_licencia.map(t => {
      const poolsTipo = poolsEnriquecidos.filter(p => p.tipo_licencia_id === t.id);
      const total = poolsTipo.reduce((s, p) => s + p.total_licencias, 0);
      const asignadas = poolsTipo.reduce((s, p) => s + p.licencias_asignadas, 0);
      const disponibles = Math.max(0, total - asignadas);
      return {
        ...t,
        total_licencias: total,
        licencias_asignadas: asignadas,
        licencias_disponibles: disponibles,
        porcentaje_uso: total > 0 ? Number(((asignadas / total) * 100).toFixed(2)) : 0,
        dominios_asociados: poolsTipo.map(p => ({
          dominio: p.dominio,
          total: p.total_licencias,
          asignadas: p.licencias_asignadas,
          disponibles: p.licencias_disponibles
        }))
      };
    });

    // Ranking de Establecimientos con más licencias activas y desglose por tipo de licencia (O(N) indexado)
    const userByIdMap = new Map(usuarios_m365.map(u => [u.id, u]));
    const estByIdMap = new Map(establecimientos.map(e => [e.id, e]));
    const cupoByIdDash = new Map(cupos_licencia.map(c => [c.id, c]));
    const tipoByIdDash = new Map(tipos_licencia.map(t => [t.id, t]));
    const conteoPorEstablecimiento = {};

    const ensureEstBucket = (est) => {
      const key = est ? est.id : 0;
      if (!conteoPorEstablecimiento[key]) {
        conteoPorEstablecimiento[key] = {
          id: key,
          codigo_unidad: est ? est.codigo_unidad : 0,
          nombre: est ? est.nombre : 'SIN ESTABLECIMIENTO ASIGNADO',
          sector: est ? est.sector : 'OTRO',
          dominio_sugerido: est ? est.dominio_sugerido : '',
          licencias_activas: 0,
          por_licencia: {
            O365_E3: 0,
            O365_E1: 0,
            M365_BUS_BASIC: 0,
            O365_A3_FACULTY: 0,
            O365_A3_STUDENT: 0
          },
          usuarios_activos: new Set()
        };
      }
      return conteoPorEstablecimiento[key];
    };

    for (const u of usuarios_m365) {
      if (u.estado_cuenta !== 'ACTIVO') continue;
      const bucket = ensureEstBucket(estByIdMap.get(u.establecimiento_id));
      bucket.usuarios_activos.add(u.id);
    }

    for (const a of asignaciones_licencia) {
      if (a.estado !== 'ACTIVA') continue;
      const u = userByIdMap.get(a.usuario_id);
      if (!u) continue;
      const bucket = ensureEstBucket(estByIdMap.get(u.establecimiento_id));
      bucket.licencias_activas += 1;
      bucket.usuarios_activos.add(u.id);
      const cupo = cupoByIdDash.get(a.cupo_licencia_id);
      const tipo = cupo ? tipoByIdDash.get(cupo.tipo_licencia_id) : null;
      if (tipo && bucket.por_licencia[tipo.codigo_sku] !== undefined) {
        bucket.por_licencia[tipo.codigo_sku] += 1;
      }
    }

    const rankingEstablecimientos = Object.values(conteoPorEstablecimiento)
      .map(item => ({
        ...item,
        usuarios_activos: item.usuarios_activos.size
      }))
      .sort((a, b) => b.licencias_activas - a.licencias_activas || b.usuarios_activos - a.usuarios_activos);

    // Estadísticas de Altas y Bajas por mes
    const mesesMap = {};
    let totalAltasHistoricas = 0;
    let totalBajasHistoricas = 0;

    for (const m of movimientos_licencia) {
      const fecha = m.fecha_movimiento ? new Date(m.fecha_movimiento) : new Date();
      const periodo = `${fecha.getFullYear()}-${String(fecha.getMonth() + 1).padStart(2, '0')}`;
      if (!mesesMap[periodo]) {
        mesesMap[periodo] = { periodo, altas: 0, bajas: 0, cambios: 0 };
      }
      if (m.tipo_movimiento === 'ALTA' || m.tipo_movimiento === 'CARGA_MASIVA') {
        mesesMap[periodo].altas += 1;
        totalAltasHistoricas += 1;
      } else if (m.tipo_movimiento === 'BAJA') {
        mesesMap[periodo].bajas += 1;
        totalBajasHistoricas += 1;
      } else if (m.tipo_movimiento === 'CAMBIO_LICENCIA') {
        mesesMap[periodo].cambios += 1;
      }
    }

    const evolucionMensual = Object.values(mesesMap).sort((a, b) => a.periodo.localeCompare(b.periodo));

    res.json({
      kpis: {
        tenant: {
          total: totalTenant,
          asignadas: asignadasTenant,
          disponibles: disponiblesTenant,
          porcentaje_uso: totalTenant > 0 ? Number(((asignadasTenant / totalTenant) * 100).toFixed(2)) : 0
        },
        funcionarios: {
          total: totalFuncionarios,
          asignadas: asignadasFuncionarios,
          disponibles: disponiblesFuncionarios,
          porcentaje_uso: totalFuncionarios > 0 ? Number(((asignadasFuncionarios / totalFuncionarios) * 100).toFixed(2)) : 0
        },
        estudiantes: {
          total: totalEstudiantes,
          asignadas: asignadasEstudiantes,
          disponibles: disponiblesEstudiantes,
          porcentaje_uso: totalEstudiantes > 0 ? Number(((asignadasEstudiantes / totalEstudiantes) * 100).toFixed(4)) : 0
        },
        usuarios: (() => {
          const activeUserIdsWithLic = new Set(
            asignaciones_licencia.filter(a => a.estado === 'ACTIVA').map(a => a.usuario_id)
          );
          const bloqueadasList = usuarios_m365.filter(u => Boolean(u.cuenta_bloqueada));
          return {
            total: usuarios_m365.length,
            activos: usuarios_m365.filter(u => u.estado_cuenta === 'ACTIVO').length,
            bajas: usuarios_m365.filter(u => u.estado_cuenta === 'BAJA').length,
            bloqueadas: bloqueadasList.length,
            bloqueadas_con_licencia: bloqueadasList.filter(u => activeUserIdsWithLic.has(u.id)).length
          };
        })(),
        movimientos: {
          altas: totalAltasHistoricas,
          bajas: totalBajasHistoricas,
          neto: totalAltasHistoricas - totalBajasHistoricas
        }
      },
      resumenPorDominio,
      resumenPorTipoLicencia,
      pools: poolsEnriquecidos,
      rankingEstablecimientos,
      evolucionMensual,
      ultimosMovimientos: movimientos_licencia.slice(0, 12),
      dbStatus: getDbStatus()
    });
  } catch (err) {
    console.error('[DASHBOARD ERROR]:', err);
    res.status(500).json({ error: 'Error cargando indicadores del dashboard.' });
  }
});

// ============================================================================
// ENDPOINTS DE CUPOS Y TIPOS DE LICENCIA (/api/licencias/*)
// ============================================================================
app.get('/api/licencias/cupos', requireAuth, async (req, res) => {
  try {
    const state = getScopedState(await getFullState(), req.user);
    const { dominios, tipos_licencia, cupos_licencia, asignaciones_licencia, usuarios_m365, establecimientos } = state;

    const userByIdMap = new Map(usuarios_m365.map(u => [u.id, u]));
    const estByIdMap = new Map(establecimientos.map(e => [e.id, e]));
    const asigsByCupoMap = new Map();
    for (const a of asignaciones_licencia) {
      if (a.estado !== 'ACTIVA') continue;
      if (!asigsByCupoMap.has(a.cupo_licencia_id)) {
        asigsByCupoMap.set(a.cupo_licencia_id, []);
      }
      asigsByCupoMap.get(a.cupo_licencia_id).push(a);
    }

    const result = cupos_licencia.map(c => {
      const dom = dominios.find(d => d.id === c.dominio_id) || {};
      const tipo = tipos_licencia.find(t => t.id === c.tipo_licencia_id) || {};
      const asigsActivas = asigsByCupoMap.get(c.id) || [];
      const asignadas = asigsActivas.length;
      const disponibles = Math.max(0, c.total_licencias - asignadas);

      let asignadasMaquinas = 0;
      let asignadasEstudiantes = 0;
      let asignadasFuncionarios = 0;
      for (const a of asigsActivas) {
        const u = userByIdMap.get(a.usuario_id);
        if (!u) continue;
        if (u.tipo_cuenta === 'MAQUINA' || u.tipo_usuario === 'MAQUINA') {
          asignadasMaquinas++;
        } else if (u.tipo_usuario === 'ESTUDIANTE') {
          asignadasEstudiantes++;
        } else {
          asignadasFuncionarios++;
        }
      }

      const usuariosAsignados = asigsActivas.slice(0, 300).map(a => {
        const u = userByIdMap.get(a.usuario_id) || {};
        const est = estByIdMap.get(u.establecimiento_id);
        return {
          asignacion_id: a.id,
          usuario_id: u.id,
          nombre_completo: u.nombre_completo,
          email: u.email,
          rut: u.rut,
          cargo: u.cargo,
          establecimiento: est ? est.nombre : 'Sin establecimiento',
          fecha_alta: a.fecha_alta,
          numero_ticket: a.numero_ticket
        };
      });

      return {
        ...c,
        dominio: dom.dominio,
        dominio_nombre: dom.nombre,
        sector: dom.sector,
        codigo_sku: tipo.codigo_sku,
        sku_microsoft: tipo.sku_microsoft,
        licencia_nombre: tipo.nombre,
        categoria: tipo.categoria,
        incluye_apps: tipo.incluye_apps,
        incluye_teams: tipo.incluye_teams,
        color_hex: tipo.color_hex,
        licencias_asignadas: asignadas,
        licencias_disponibles: disponibles,
        asignadas_maquinas: asignadasMaquinas,
        asignadas_estudiantes: asignadasEstudiantes,
        asignadas_funcionarios: asignadasFuncionarios,
        asignadas_personas: asignadasEstudiantes + asignadasFuncionarios,
        porcentaje_uso: c.total_licencias > 0 ? Number(((asignadas / c.total_licencias) * 100).toFixed(2)) : 0,
        usuarios_asignados: usuariosAsignados
      };
    });

    res.json({
      cupos: result,
      dominios,
      tipos_licencia
    });
  } catch (err) {
    console.error('[CUPOS ERROR]:', err);
    res.status(500).json({ error: 'Error obteniendo cupos de licencias.' });
  }
});

app.put('/api/licencias/cupos/:id', requireAuth, requireSystemAdmin, async (req, res) => {
  try {
    const cupoId = Number(req.params.id);
    const { total_licencias, umbral_alerta_pct, observacion, motivo } = req.body;
    const nuevoTotal = Number(total_licencias);

    if (isNaN(nuevoTotal) || nuevoTotal < 0) {
      return res.status(400).json({ error: 'El total de licencias debe ser un número mayor o igual a 0.' });
    }

    const state = await getFullState();
    const cupo = state.cupos_licencia.find(c => c.id === cupoId);
    if (!cupo) {
      return res.status(404).json({ error: 'Pool de licencias no encontrado.' });
    }

    const asignadasActuales = state.asignaciones_licencia.filter(
      a => a.cupo_licencia_id === cupoId && a.estado === 'ACTIVA'
    ).length;

    if (nuevoTotal < asignadasActuales) {
      return res.status(400).json({
        error: `No puede reducir el cupo total (${nuevoTotal}) por debajo de las licencias actualmente asignadas (${asignadasActuales}).`
      });
    }

    const dom = state.dominios.find(d => d.id === cupo.dominio_id) || {};
    const tipo = state.tipos_licencia.find(t => t.id === cupo.tipo_licencia_id) || {};
    const totalAnterior = cupo.total_licencias;
    const nowIso = new Date().toISOString();
    const pool = getPool();

    if (isPgAvailable() && pool) {
      await pool.query(
        `UPDATE cupos_licencia
         SET total_licencias = $1, umbral_alerta_pct = $2, observacion = $3
         WHERE id = $4`,
        [nuevoTotal, Number(umbral_alerta_pct || cupo.umbral_alerta_pct), observacion ?? cupo.observacion, cupoId]
      );

      await pool.query(
        `INSERT INTO movimientos_licencia
         (tipo_movimiento, usuario_id, usuario_email, usuario_nombre, cupo_licencia_id, dominio_nombre, licencia_nombre, establecimiento_nombre, motivo, ticket_referencia, ejecutado_por, fecha_movimiento)
         VALUES ($1, NULL, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          'AJUSTE_CUPO',
          dom.dominio,
          `Pool ${tipo.nombre}`,
          cupoId,
          dom.dominio,
          tipo.nombre,
          'TENANT CMDS',
          motivo || `Ajuste de cupo contratado de ${totalAnterior} a ${nuevoTotal} licencias`,
          'AJUSTE-ADMIN',
          req.user.username,
          nowIso
        ]
      );
    } else {
      const store = readLocalStore();
      const target = store.cupos_licencia.find(c => c.id === cupoId);
      if (target) {
        target.total_licencias = nuevoTotal;
        target.umbral_alerta_pct = Number(umbral_alerta_pct || target.umbral_alerta_pct);
        target.observacion = observacion ?? target.observacion;
      }
      const nextMovId = store.movimientos_licencia.reduce((m, x) => Math.max(m, x.id || 0), 0) + 1;
      store.movimientos_licencia.unshift({
        id: nextMovId,
        tipo_movimiento: 'AJUSTE_CUPO',
        usuario_id: null,
        usuario_email: dom.dominio,
        usuario_nombre: `Pool ${tipo.nombre}`,
        cupo_licencia_id: cupoId,
        dominio_nombre: dom.dominio,
        licencia_nombre: tipo.nombre,
        establecimiento_nombre: 'TENANT CMDS',
        motivo: motivo || `Ajuste de cupo contratado de ${totalAnterior} a ${nuevoTotal} licencias`,
        ticket_referencia: 'AJUSTE-ADMIN',
        ejecutado_por: req.user.username,
        fecha_movimiento: nowIso
      });
      writeLocalStore(store);
    }

    res.json({ status: 'ok', message: 'Cupo de licencias actualizado correctamente.' });
  } catch (err) {
    console.error('[UPDATE CUPO ERROR]:', err);
    res.status(500).json({ error: 'Error actualizando el cupo de licencias.' });
  }
});

// ============================================================================
// ENDPOINTS DE USUARIOS MICROSOFT 365 Y ASIGNACIÓN DE LICENCIAS (/api/usuarios/*)
// ============================================================================
let usuariosMemCache = {
  version: -1,
  enrichedUsers: [],
  allJsonStr: '',
  allGzipBuf: null
};

app.get('/api/usuarios', requireAuth, async (req, res) => {
  try {
    const state = await getFullState();
    const curVer = getStateVersion();
    const {
      search,
      dominio_id,
      tipo_licencia_id,
      establecimiento_id,
      sector,
      estado_cuenta,
      tipo_usuario,
      tipo_cuenta,
      page,
      limit
    } = req.query;
    const restrictedSector = getRestrictedSector(req.user);
    const effectiveSector = restrictedSector || sector;
    const isPaginated = page !== undefined || limit !== undefined;
    const pageNum = Math.max(1, Number(page || 1));
    const limitNum = Math.max(10, Math.min(500, Number(limit || 100)));
    const hasFilters = Boolean(
      search || dominio_id || tipo_licencia_id || establecimiento_id || effectiveSector || estado_cuenta || tipo_usuario || tipo_cuenta
    );
    const acceptEnc = String(req.headers['accept-encoding'] || '');

    if (usuariosMemCache.version !== curVer) {
      const {
        dominios,
        tipos_licencia,
        cupos_licencia,
        establecimientos,
        usuarios_m365,
        asignaciones_licencia
      } = state;

      const domById = new Map(dominios.map(d => [d.id, d]));
      const estById = new Map(establecimientos.map(e => [e.id, e]));
      const cupoById = new Map(cupos_licencia.map(c => [c.id, c]));
      const tipoById = new Map(tipos_licencia.map(t => [t.id, t]));

      const asigsByUserId = new Map();
      for (const a of asignaciones_licencia) {
        if (!asigsByUserId.has(a.usuario_id)) {
          asigsByUserId.set(a.usuario_id, []);
        }
        const cupo = cupoById.get(a.cupo_licencia_id) || {};
        const tipo = tipoById.get(cupo.tipo_licencia_id) || {};
        asigsByUserId.get(a.usuario_id).push({
          id: a.id,
          cupo_licencia_id: a.cupo_licencia_id,
          tipo_licencia_id: cupo.tipo_licencia_id,
          estado: a.estado,
          licencia_nombre: tipo.nombre,
          incluye_teams: tipo.incluye_teams,
          color_hex: tipo.color_hex,
          fecha_alta: a.fecha_alta,
          fecha_baja: a.fecha_baja,
          motivo_baja: a.motivo_baja,
          numero_ticket: a.numero_ticket,
          asignado_por: a.asignado_por
        });
      }

      const enrichedUsers = usuarios_m365.map(u => {
        const dom = domById.get(u.dominio_id) || {};
        const est = estById.get(u.establecimiento_id) || null;
        const misAsignaciones = asigsByUserId.get(u.id) || [];
        const licenciasActivas = misAsignaciones.filter(a => a.estado === 'ACTIVA');

        const tipoCuentaNorm = u.tipo_cuenta || (u.tipo_usuario === 'MAQUINA' ? 'MAQUINA' : 'PERSONA');
        const item = {
          id: u.id,
          rut: u.rut || '',
          nombres: u.nombres,
          apellidos: u.apellidos,
          nombre_completo: u.nombre_completo,
          email: u.email,
          email_alias: u.email_alias || '',
          m365_object_id: u.m365_object_id || '',
          dominio_id: u.dominio_id,
          establecimiento_id: u.establecimiento_id,
          cargo: u.cargo || '',
          departamento: u.departamento || '',
          tipo_cuenta: tipoCuentaNorm,
          tipo_usuario: u.tipo_usuario,
          estado_cuenta: u.estado_cuenta,
          cuenta_bloqueada: Boolean(u.cuenta_bloqueada),
          dominio: dom.dominio,
          dominio_sector: dom.sector,
          establecimiento_nombre: est ? est.nombre : 'Sin Establecimiento',
          licencias_activas: licenciasActivas
        };
        if (misAsignaciones.length > licenciasActivas.length) {
          item.historial_asignaciones = misAsignaciones;
        }
        return item;
      });

      const allJsonStr = JSON.stringify({
        usuarios: enrichedUsers,
        total: enrichedUsers.length
      });
      const allGzipBuf = zlib.gzipSync(Buffer.from(allJsonStr, 'utf8'));

      usuariosMemCache = {
        version: curVer,
        enrichedUsers,
        allJsonStr,
        allGzipBuf
      };
    }

    if (!isPaginated && !hasFilters) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      if (acceptEnc.includes('gzip') && usuariosMemCache.allGzipBuf) {
        res.setHeader('Content-Encoding', 'gzip');
        return res.send(usuariosMemCache.allGzipBuf);
      }
      return res.send(usuariosMemCache.allJsonStr);
    }

    const q = search && String(search).trim() !== '' ? String(search).trim().toLowerCase() : '';
    const domNum = dominio_id ? Number(dominio_id) : null;
    const estNum = establecimiento_id ? Number(establecimiento_id) : null;
    const targetLicNum = tipo_licencia_id && tipo_licencia_id !== 'SIN_LICENCIA' ? Number(tipo_licencia_id) : null;

    const filtered = [];
    const sinLicenciaIds = [];

    for (let i = 0; i < usuariosMemCache.enrichedUsers.length; i++) {
      const u = usuariosMemCache.enrichedUsers[i];
      if (domNum !== null && u.dominio_id !== domNum) continue;
      if (estNum !== null && u.establecimiento_id !== estNum) continue;
      if (effectiveSector && u.dominio_sector !== effectiveSector) continue;
      if (estado_cuenta) {
        if (estado_cuenta === 'BLOQUEADA') {
          if (!u.cuenta_bloqueada) continue;
        } else if (estado_cuenta === 'BLOQUEADA_CON_LICENCIA') {
          if (!u.cuenta_bloqueada || !(u.licencias_activas && u.licencias_activas.length > 0)) continue;
        } else if (u.estado_cuenta !== estado_cuenta) {
          continue;
        }
      }
      if (tipo_cuenta && u.tipo_cuenta !== tipo_cuenta) continue;
      if (tipo_usuario) {
        const esMaq = u.tipo_cuenta === 'MAQUINA' || u.tipo_usuario === 'MAQUINA';
        if (tipo_usuario === 'PERSONA_TODAS') {
          if (esMaq) continue;
        } else if (tipo_usuario === 'MAQUINA') {
          if (!esMaq) continue;
        } else if (u.tipo_usuario !== tipo_usuario) {
          continue;
        }
      }
      const hasAnyLic = u.licencias_activas && u.licencias_activas.length > 0;
      if (tipo_licencia_id) {
        if (tipo_licencia_id === 'SIN_LICENCIA') {
          if (hasAnyLic) continue;
        } else if (targetLicNum !== null) {
          const hasLic = hasAnyLic && u.licencias_activas.some(la => la.tipo_licencia_id === targetLicNum);
          if (!hasLic) continue;
        }
      }
      if (q) {
        const match =
          (u.nombre_completo && u.nombre_completo.toLowerCase().includes(q)) ||
          (u.email && u.email.toLowerCase().includes(q)) ||
          (u.email_alias && u.email_alias.toLowerCase().includes(q)) ||
          (u.rut && u.rut.toLowerCase().includes(q)) ||
          (u.cargo && u.cargo.toLowerCase().includes(q)) ||
          (u.departamento && u.departamento.toLowerCase().includes(q)) ||
          (u.establecimiento_nombre && u.establecimiento_nombre.toLowerCase().includes(q));
        if (!match) continue;
      }
      if (!hasAnyLic && sinLicenciaIds.length < 3000) {
        sinLicenciaIds.push(u.id);
      }
      filtered.push(u);
    }

    const rowsToReturn = isPaginated
      ? filtered.slice((pageNum - 1) * limitNum, pageNum * limitNum)
      : filtered;

    const payloadStr = JSON.stringify({
      usuarios: rowsToReturn,
      total: filtered.length,
      page: pageNum,
      total_pages: Math.max(1, Math.ceil(filtered.length / limitNum)),
      sin_licencia_count: sinLicenciaIds.length,
      sin_licencia_ids: sinLicenciaIds
    });

    if (acceptEnc.includes('gzip')) {
      zlib.gzip(Buffer.from(payloadStr, 'utf8'), (err, compressed) => {
        if (err) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          return res.send(payloadStr);
        }
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Encoding', 'gzip');
        res.send(compressed);
      });
    } else {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.send(payloadStr);
    }
  } catch (err) {
    console.error('[GET USUARIOS ERROR]:', err);
    res.status(500).json({ error: 'Error obteniendo listado de usuarios Microsoft 365.' });
  }
});

// Crear Usuario M365 + Asignar Licencia (Alta)
app.post('/api/usuarios', requireAuth, requireWriteAccess, async (req, res) => {
  try {
    const {
      rut,
      nombres,
      apellidos,
      email,
      email_alias,
      dominio_id,
      establecimiento_id,
      cargo,
      departamento,
      tipo_cuenta,
      tipo_usuario,
      cupo_licencia_id,
      numero_ticket,
      observaciones
    } = req.body;

    if (!nombres || !apellidos || !email || !dominio_id) {
      return res.status(400).json({ error: 'Nombres, apellidos, correo electrónico y dominio son obligatorios.' });
    }

    const state = await getFullState();
    const dom = state.dominios.find(d => d.id === Number(dominio_id));
    if (!dom) {
      return res.status(400).json({ error: 'El dominio seleccionado no es válido.' });
    }

    // Validar permiso sectorial del operador
    if (!canManageSector(req.user, dom.sector)) {
      return res.status(403).json({
        error: `Su perfil (${req.user.ambito}) solo permite gestionar cuentas del sector ${req.user.ambito}, no del dominio @${dom.dominio}.`
      });
    }

    const cleanEmail = String(email).trim().toLowerCase();
    if (!cleanEmail.endsWith(`@${dom.dominio.toLowerCase()}`)) {
      return res.status(400).json({
        error: `La dirección de correo (${cleanEmail}) debe pertenecer al dominio seleccionado (@${dom.dominio}).`
      });
    }

    const emailExiste = state.usuarios_m365.find(u => u.email.toLowerCase() === cleanEmail);
    if (emailExiste) {
      return res.status(409).json({
        error: `Ya existe un usuario registrado con el correo ${cleanEmail}.`
      });
    }

    // Si seleccionó licencia a asignar inmediatamente, validar cupo y disponibilidad
    let cupoSeleccionado = null;
    let tipoLicenciaObj = null;
    if (cupo_licencia_id) {
      cupoSeleccionado = state.cupos_licencia.find(c => c.id === Number(cupo_licencia_id));
      if (!cupoSeleccionado) {
        return res.status(400).json({ error: 'El pool de licencia seleccionado no existe.' });
      }
      if (cupoSeleccionado.dominio_id !== dom.id) {
        return res.status(400).json({ error: 'La licencia seleccionada no corresponde al dominio del usuario.' });
      }
      const asignadas = state.asignaciones_licencia.filter(
        a => a.cupo_licencia_id === cupoSeleccionado.id && a.estado === 'ACTIVA'
      ).length;
      if (asignadas >= cupoSeleccionado.total_licencias) {
        return res.status(400).json({
          error: `No quedan licencias disponibles en este pool (${asignadas}/${cupoSeleccionado.total_licencias} utilizadas).`
        });
      }
      tipoLicenciaObj = state.tipos_licencia.find(t => t.id === cupoSeleccionado.tipo_licencia_id);
    }

    const nombreCompleto = `${String(nombres).trim()} ${String(apellidos).trim()}`.trim();
    const estObj = state.establecimientos.find(e => e.id === Number(establecimiento_id)) || null;
    const nowIso = new Date().toISOString();
    const tipoCuentaFinal = tipo_cuenta === 'MAQUINA' || tipo_usuario === 'MAQUINA' ? 'MAQUINA' : 'PERSONA';
    const categoriaInferida =
      tipoCuentaFinal === 'MAQUINA'
        ? 'MAQUINA'
        : tipo_usuario || (tipoLicenciaObj && tipoLicenciaObj.categoria === 'ESTUDIANTE' ? 'ESTUDIANTE' : 'FUNCIONARIO');

    const cleanAlias = email_alias ? String(email_alias).trim().toLowerCase() : '';
    const pool = getPool();
    let nuevoUsuarioId = null;

    if (isPgAvailable() && pool) {
      const insertUser = await pool.query(
        `INSERT INTO usuarios_m365
         (rut, nombres, apellidos, nombre_completo, email, email_alias, dominio_id, establecimiento_id, cargo, departamento, tipo_cuenta, tipo_usuario, estado_cuenta, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'ACTIVO', $13, $13)
         RETURNING id`,
        [
          rut || '',
          String(nombres).trim(),
          String(apellidos).trim(),
          nombreCompleto,
          cleanEmail,
          cleanAlias,
          dom.id,
          estObj ? estObj.id : null,
          cargo || '',
          departamento || '',
          tipoCuentaFinal,
          categoriaInferida,
          nowIso
        ]
      );
      nuevoUsuarioId = insertUser.rows[0].id;

      if (cupoSeleccionado && tipoLicenciaObj) {
        await pool.query(
          `INSERT INTO asignaciones_licencia
           (usuario_id, cupo_licencia_id, estado, numero_ticket, asignado_por, observaciones, fecha_alta)
           VALUES ($1, $2, 'ACTIVA', $3, $4, $5, $6)`,
          [
            nuevoUsuarioId,
            cupoSeleccionado.id,
            numero_ticket || 'ALTA-WEB',
            req.user.username,
            observaciones || 'Alta de usuario y asignación de licencia M365',
            nowIso
          ]
        );

        await pool.query(
          `INSERT INTO movimientos_licencia
           (tipo_movimiento, usuario_id, usuario_email, usuario_nombre, cupo_licencia_id, dominio_nombre, licencia_nombre, establecimiento_nombre, motivo, ticket_referencia, ejecutado_por, fecha_movimiento)
           VALUES ('ALTA', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [
            nuevoUsuarioId,
            cleanEmail,
            nombreCompleto,
            cupoSeleccionado.id,
            dom.dominio,
            tipoLicenciaObj.nombre,
            estObj ? estObj.nombre : 'SIN ESTABLECIMIENTO',
            observaciones || 'Alta de usuario y entrega de licencia Microsoft 365',
            numero_ticket || 'ALTA-WEB',
            req.user.username,
            nowIso
          ]
        );
      }
    } else {
      const store = readLocalStore();
      nuevoUsuarioId = store.usuarios_m365.reduce((m, x) => Math.max(m, x.id || 0), 0) + 1;
      store.usuarios_m365.unshift({
        id: nuevoUsuarioId,
        rut: rut || '',
        nombres: String(nombres).trim(),
        apellidos: String(apellidos).trim(),
        nombre_completo: nombreCompleto,
        email: cleanEmail,
        email_alias: cleanAlias,
        dominio_id: dom.id,
        establecimiento_id: estObj ? estObj.id : null,
        cargo: cargo || '',
        departamento: departamento || '',
        tipo_usuario: categoriaInferida,
        estado_cuenta: 'ACTIVO',
        created_at: nowIso,
        updated_at: nowIso
      });

      if (cupoSeleccionado && tipoLicenciaObj) {
        const nextAsigId = store.asignaciones_licencia.reduce((m, x) => Math.max(m, x.id || 0), 0) + 1;
        store.asignaciones_licencia.unshift({
          id: nextAsigId,
          usuario_id: nuevoUsuarioId,
          cupo_licencia_id: cupoSeleccionado.id,
          estado: 'ACTIVA',
          numero_ticket: numero_ticket || 'ALTA-WEB',
          asignado_por: req.user.username,
          observaciones: observaciones || 'Alta de usuario y asignación de licencia M365',
          fecha_alta: nowIso,
          fecha_baja: null,
          motivo_baja: null
        });

        const nextMovId = store.movimientos_licencia.reduce((m, x) => Math.max(m, x.id || 0), 0) + 1;
        store.movimientos_licencia.unshift({
          id: nextMovId,
          tipo_movimiento: 'ALTA',
          usuario_id: nuevoUsuarioId,
          usuario_email: cleanEmail,
          usuario_nombre: nombreCompleto,
          cupo_licencia_id: cupoSeleccionado.id,
          dominio_nombre: dom.dominio,
          licencia_nombre: tipoLicenciaObj.nombre,
          establecimiento_nombre: estObj ? estObj.nombre : 'SIN ESTABLECIMIENTO',
          motivo: observaciones || 'Alta de usuario y entrega de licencia Microsoft 365',
          ticket_referencia: numero_ticket || 'ALTA-WEB',
          ejecutado_por: req.user.username,
          fecha_movimiento: nowIso
        });
      }
      writeLocalStore(store);
    }

    res.status(201).json({
      status: 'ok',
      message: cupoSeleccionado
        ? `Usuario ${cleanEmail} creado y licencia ${tipoLicenciaObj.nombre} asignada exitosamente.`
        : `Usuario ${cleanEmail} registrado exitosamente.`,
      usuario_id: nuevoUsuarioId
    });
  } catch (err) {
    console.error('[CREATE USUARIO ERROR]:', err);
    res.status(500).json({ error: 'Error al registrar el usuario.' });
  }
});

// Editar datos de Usuario M365
app.put('/api/usuarios/:id', requireAuth, requireWriteAccess, async (req, res) => {
  try {
    const userId = Number(req.params.id);
    const { rut, nombres, apellidos, email_alias, establecimiento_id, cargo, departamento, tipo_cuenta, tipo_usuario } = req.body;

    const state = await getFullState();
    const user = state.usuarios_m365.find(u => u.id === userId);
    if (!user) {
      return res.status(404).json({ error: 'Usuario no encontrado.' });
    }

    const dom = state.dominios.find(d => d.id === user.dominio_id) || {};
    if (!canManageSector(req.user, dom.sector)) {
      return res.status(403).json({
        error: `No tiene permisos para modificar usuarios del dominio @${dom.dominio}.`
      });
    }

    const nuevosNombres = nombres ? String(nombres).trim() : user.nombres;
    const nuevosApellidos = apellidos ? String(apellidos).trim() : user.apellidos;
    const nombreCompleto = `${nuevosNombres} ${nuevosApellidos}`.trim();
    const nuevoAlias = email_alias !== undefined ? String(email_alias || '').trim().toLowerCase() : (user.email_alias || '');
    const nuevoTipoCuenta = tipo_cuenta || (tipo_usuario === 'MAQUINA' ? 'MAQUINA' : user.tipo_cuenta || 'PERSONA');
    const nuevoTipoUsuario =
      nuevoTipoCuenta === 'MAQUINA'
        ? 'MAQUINA'
        : tipo_usuario && tipo_usuario !== 'MAQUINA'
        ? tipo_usuario
        : user.tipo_usuario === 'MAQUINA'
        ? 'FUNCIONARIO'
        : user.tipo_usuario;
    const nowIso = new Date().toISOString();
    const pool = getPool();

    if (isPgAvailable() && pool) {
      await pool.query(
        `UPDATE usuarios_m365
         SET rut = $1, nombres = $2, apellidos = $3, nombre_completo = $4, email_alias = $5, establecimiento_id = $6, cargo = $7, departamento = $8, tipo_cuenta = $9, tipo_usuario = $10, updated_at = $11
         WHERE id = $12`,
        [
          rut ?? user.rut,
          nuevosNombres,
          nuevosApellidos,
          nombreCompleto,
          nuevoAlias,
          establecimiento_id ? Number(establecimiento_id) : user.establecimiento_id,
          cargo ?? user.cargo,
          departamento ?? user.departamento,
          nuevoTipoCuenta,
          nuevoTipoUsuario,
          nowIso,
          userId
        ]
      );
    } else {
      const store = readLocalStore();
      const target = store.usuarios_m365.find(u => u.id === userId);
      if (target) {
        target.rut = rut ?? target.rut;
        target.nombres = nuevosNombres;
        target.apellidos = nuevosApellidos;
        target.nombre_completo = nombreCompleto;
        target.email_alias = nuevoAlias;
        target.establecimiento_id = establecimiento_id ? Number(establecimiento_id) : target.establecimiento_id;
        target.cargo = cargo ?? target.cargo;
        target.departamento = departamento ?? target.departamento;
        target.tipo_cuenta = nuevoTipoCuenta;
        target.tipo_usuario = nuevoTipoUsuario;
        target.updated_at = nowIso;
        writeLocalStore(store);
      }
    }

    res.json({ status: 'ok', message: 'Ficha del usuario actualizada correctamente.' });
  } catch (err) {
    console.error('[UPDATE USUARIO ERROR]:', err);
    res.status(500).json({ error: 'Error actualizando usuario.' });
  }
});

// Asignar Licencia a un Usuario Existente (Alta)
app.post('/api/usuarios/:id/asignar', requireAuth, requireWriteAccess, async (req, res) => {
  try {
    const userId = Number(req.params.id);
    const { cupo_licencia_id, numero_ticket, observaciones } = req.body;

    if (!cupo_licencia_id) {
      return res.status(400).json({ error: 'Debe seleccionar el tipo de licencia a asignar.' });
    }

    const state = await getFullState();
    const user = state.usuarios_m365.find(u => u.id === userId);
    if (!user) {
      return res.status(404).json({ error: 'Usuario no encontrado.' });
    }

    const dom = state.dominios.find(d => d.id === user.dominio_id) || {};
    if (!canManageSector(req.user, dom.sector)) {
      return res.status(403).json({
        error: `No tiene permisos para asignar licencias en el dominio @${dom.dominio}.`
      });
    }

    const cupo = state.cupos_licencia.find(c => c.id === Number(cupo_licencia_id));
    if (!cupo || cupo.dominio_id !== user.dominio_id) {
      return res.status(400).json({ error: 'El pool de licencia no corresponde al dominio del usuario.' });
    }

    const yaTieneMisma = state.asignaciones_licencia.find(
      a => a.usuario_id === userId && a.cupo_licencia_id === cupo.id && a.estado === 'ACTIVA'
    );
    if (yaTieneMisma) {
      return res.status(409).json({ error: 'El usuario ya posee una licencia activa de este mismo tipo.' });
    }

    const asignadas = state.asignaciones_licencia.filter(
      a => a.cupo_licencia_id === cupo.id && a.estado === 'ACTIVA'
    ).length;
    if (asignadas >= cupo.total_licencias) {
      return res.status(400).json({
        error: `Sin stock disponible: este pool tiene ${asignadas} de ${cupo.total_licencias} licencias ocupadas.`
      });
    }

    const tipo = state.tipos_licencia.find(t => t.id === cupo.tipo_licencia_id) || {};
    const est = state.establecimientos.find(e => e.id === user.establecimiento_id);
    const nowIso = new Date().toISOString();
    const pool = getPool();

    if (isPgAvailable() && pool) {
      await pool.query(`UPDATE usuarios_m365 SET estado_cuenta = 'ACTIVO', updated_at = $1 WHERE id = $2`, [nowIso, userId]);
      await pool.query(
        `INSERT INTO asignaciones_licencia (usuario_id, cupo_licencia_id, estado, numero_ticket, asignado_por, observaciones, fecha_alta)
         VALUES ($1, $2, 'ACTIVA', $3, $4, $5, $6)`,
        [userId, cupo.id, numero_ticket || 'ALTA-LIC', req.user.username, observaciones || 'Asignación de licencia M365', nowIso]
      );
      await pool.query(
        `INSERT INTO movimientos_licencia
         (tipo_movimiento, usuario_id, usuario_email, usuario_nombre, cupo_licencia_id, dominio_nombre, licencia_nombre, establecimiento_nombre, motivo, ticket_referencia, ejecutado_por, fecha_movimiento)
         VALUES ('ALTA', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          userId,
          user.email,
          user.nombre_completo,
          cupo.id,
          dom.dominio,
          tipo.nombre,
          est ? est.nombre : 'SIN ESTABLECIMIENTO',
          observaciones || 'Asignación de licencia Microsoft 365',
          numero_ticket || 'ALTA-LIC',
          req.user.username,
          nowIso
        ]
      );
    } else {
      const store = readLocalStore();
      const targetUser = store.usuarios_m365.find(u => u.id === userId);
      if (targetUser) {
        targetUser.estado_cuenta = 'ACTIVO';
        targetUser.updated_at = nowIso;
      }
      const nextAsigId = store.asignaciones_licencia.reduce((m, x) => Math.max(m, x.id || 0), 0) + 1;
      store.asignaciones_licencia.unshift({
        id: nextAsigId,
        usuario_id: userId,
        cupo_licencia_id: cupo.id,
        estado: 'ACTIVA',
        numero_ticket: numero_ticket || 'ALTA-LIC',
        asignado_por: req.user.username,
        observaciones: observaciones || 'Asignación de licencia M365',
        fecha_alta: nowIso,
        fecha_baja: null,
        motivo_baja: null
      });
      const nextMovId = store.movimientos_licencia.reduce((m, x) => Math.max(m, x.id || 0), 0) + 1;
      store.movimientos_licencia.unshift({
        id: nextMovId,
        tipo_movimiento: 'ALTA',
        usuario_id: userId,
        usuario_email: user.email,
        usuario_nombre: user.nombre_completo,
        cupo_licencia_id: cupo.id,
        dominio_nombre: dom.dominio,
        licencia_nombre: tipo.nombre,
        establecimiento_nombre: est ? est.nombre : 'SIN ESTABLECIMIENTO',
        motivo: observaciones || 'Asignación de licencia Microsoft 365',
        ticket_referencia: numero_ticket || 'ALTA-LIC',
        ejecutado_por: req.user.username,
        fecha_movimiento: nowIso
      });
      writeLocalStore(store);
    }

    res.json({
      status: 'ok',
      message: `Licencia ${tipo.nombre} asignada a ${user.email}.`
    });
  } catch (err) {
    console.error('[ASIGNAR LICENCIA ERROR]:', err);
    res.status(500).json({ error: 'Error al asignar licencia.' });
  }
});

// Dar de Baja Licencia(s) y/o Usuario (Baja y Liberación de Stock)
app.post('/api/usuarios/:id/baja', requireAuth, requireWriteAccess, async (req, res) => {
  try {
    const userId = Number(req.params.id);
    const { asignacion_id, motivo_baja, numero_ticket, desactivar_cuenta } = req.body;

    if (!motivo_baja || String(motivo_baja).trim() === '') {
      return res.status(400).json({ error: 'Debe indicar el motivo de la baja para el registro de auditoría.' });
    }

    const state = await getFullState();
    const user = state.usuarios_m365.find(u => u.id === userId);
    if (!user) {
      return res.status(404).json({ error: 'Usuario no encontrado.' });
    }

    const dom = state.dominios.find(d => d.id === user.dominio_id) || {};
    if (!canManageSector(req.user, dom.sector)) {
      return res.status(403).json({
        error: `No tiene permisos para cursar bajas en el dominio @${dom.dominio}.`
      });
    }

    const activas = state.asignaciones_licencia.filter(
      a => a.usuario_id === userId && a.estado === 'ACTIVA' && (!asignacion_id || a.id === Number(asignacion_id))
    );

    if (activas.length === 0 && !desactivar_cuenta) {
      return res.status(400).json({ error: 'El usuario no tiene licencias activas para dar de baja.' });
    }

    const est = state.establecimientos.find(e => e.id === user.establecimiento_id);
    const nowIso = new Date().toISOString();
    const pool = getPool();

    if (isPgAvailable() && pool) {
      for (const asig of activas) {
        const cupo = state.cupos_licencia.find(c => c.id === asig.cupo_licencia_id) || {};
        const tipo = state.tipos_licencia.find(t => t.id === cupo.tipo_licencia_id) || {};

        await pool.query(
          `UPDATE asignaciones_licencia
           SET estado = 'REVOCADA', fecha_baja = $1, motivo_baja = $2
           WHERE id = $3`,
          [nowIso, motivo_baja, asig.id]
        );

        await pool.query(
          `INSERT INTO movimientos_licencia
           (tipo_movimiento, usuario_id, usuario_email, usuario_nombre, cupo_licencia_id, dominio_nombre, licencia_nombre, establecimiento_nombre, motivo, ticket_referencia, ejecutado_por, fecha_movimiento)
           VALUES ('BAJA', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [
            userId,
            user.email,
            user.nombre_completo,
            cupo.id,
            dom.dominio,
            tipo.nombre || 'Licencia M365',
            est ? est.nombre : 'SIN ESTABLECIMIENTO',
            motivo_baja,
            numero_ticket || 'BAJA-WEB',
            req.user.username,
            nowIso
          ]
        );
      }

      if (desactivar_cuenta !== false) {
        await pool.query(`UPDATE usuarios_m365 SET estado_cuenta = 'BAJA', updated_at = $1 WHERE id = $2`, [nowIso, userId]);
      }
    } else {
      const store = readLocalStore();
      for (const asig of activas) {
        const targetAsig = store.asignaciones_licencia.find(a => a.id === asig.id);
        if (targetAsig) {
          targetAsig.estado = 'REVOCADA';
          targetAsig.fecha_baja = nowIso;
          targetAsig.motivo_baja = motivo_baja;
        }
        const cupo = store.cupos_licencia.find(c => c.id === asig.cupo_licencia_id) || {};
        const tipo = store.tipos_licencia.find(t => t.id === cupo.tipo_licencia_id) || {};
        const nextMovId = store.movimientos_licencia.reduce((m, x) => Math.max(m, x.id || 0), 0) + 1;
        store.movimientos_licencia.unshift({
          id: nextMovId,
          tipo_movimiento: 'BAJA',
          usuario_id: userId,
          usuario_email: user.email,
          usuario_nombre: user.nombre_completo,
          cupo_licencia_id: cupo.id,
          dominio_nombre: dom.dominio,
          licencia_nombre: tipo.nombre || 'Licencia M365',
          establecimiento_nombre: est ? est.nombre : 'SIN ESTABLECIMIENTO',
          motivo: motivo_baja,
          ticket_referencia: numero_ticket || 'BAJA-WEB',
          ejecutado_por: req.user.username,
          fecha_movimiento: nowIso
        });
      }
      if (desactivar_cuenta !== false) {
        const targetUser = store.usuarios_m365.find(u => u.id === userId);
        if (targetUser) {
          targetUser.estado_cuenta = 'BAJA';
          targetUser.updated_at = nowIso;
        }
      }
      writeLocalStore(store);
    }

    res.json({
      status: 'ok',
      message: `Baja cursada exitosamente. Se liberaron ${activas.length} licencia(s) al stock disponible.`
    });
  } catch (err) {
    console.error('[BAJA USUARIO ERROR]:', err);
    res.status(500).json({ error: 'Error al procesar la baja.' });
  }
});

// Cambiar Tipo de Licencia (Ej: de E1 a E3 en cmds-salud.cl)
app.post('/api/usuarios/:id/cambiar-licencia', requireAuth, requireWriteAccess, async (req, res) => {
  try {
    const userId = Number(req.params.id);
    const { asignacion_actual_id, nuevo_cupo_licencia_id, motivo, numero_ticket } = req.body;

    if (!nuevo_cupo_licencia_id) {
      return res.status(400).json({ error: 'Debe indicar la nueva licencia de destino.' });
    }

    const state = await getFullState();
    const user = state.usuarios_m365.find(u => u.id === userId);
    if (!user) {
      return res.status(404).json({ error: 'Usuario no encontrado.' });
    }

    const dom = state.dominios.find(d => d.id === user.dominio_id) || {};
    if (!canManageSector(req.user, dom.sector)) {
      return res.status(403).json({
        error: `No tiene permisos para modificar licencias en el dominio @${dom.dominio}.`
      });
    }

    const nuevoCupo = state.cupos_licencia.find(c => c.id === Number(nuevo_cupo_licencia_id));
    if (!nuevoCupo || nuevoCupo.dominio_id !== user.dominio_id) {
      return res.status(400).json({ error: 'El nuevo pool de licencia no pertenece al dominio del usuario.' });
    }

    const asignadasNuevo = state.asignaciones_licencia.filter(
      a => a.cupo_licencia_id === nuevoCupo.id && a.estado === 'ACTIVA'
    ).length;
    if (asignadasNuevo >= nuevoCupo.total_licencias) {
      return res.status(400).json({ error: 'El nuevo pool seleccionado no cuenta con licencias disponibles.' });
    }

    const asigAnterior = asignacion_actual_id
      ? state.asignaciones_licencia.find(a => a.id === Number(asignacion_actual_id) && a.usuario_id === userId)
      : state.asignaciones_licencia.find(a => a.usuario_id === userId && a.estado === 'ACTIVA');

    const nuevoTipo = state.tipos_licencia.find(t => t.id === nuevoCupo.tipo_licencia_id) || {};
    const est = state.establecimientos.find(e => e.id === user.establecimiento_id);
    const nowIso = new Date().toISOString();
    const pool = getPool();

    if (isPgAvailable() && pool) {
      if (asigAnterior && asigAnterior.estado === 'ACTIVA') {
        const antCupo = state.cupos_licencia.find(c => c.id === asigAnterior.cupo_licencia_id) || {};
        const antTipo = state.tipos_licencia.find(t => t.id === antCupo.tipo_licencia_id) || {};
        await pool.query(
          `UPDATE asignaciones_licencia SET estado = 'REVOCADA', fecha_baja = $1, motivo_baja = $2 WHERE id = $3`,
          [nowIso, `Cambio de licencia hacia ${nuevoTipo.nombre}`, asigAnterior.id]
        );
        await pool.query(
          `INSERT INTO movimientos_licencia
           (tipo_movimiento, usuario_id, usuario_email, usuario_nombre, cupo_licencia_id, dominio_nombre, licencia_nombre, establecimiento_nombre, motivo, ticket_referencia, ejecutado_por, fecha_movimiento)
           VALUES ('BAJA', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [
            userId,
            user.email,
            user.nombre_completo,
            antCupo.id,
            dom.dominio,
            antTipo.nombre,
            est ? est.nombre : 'SIN ESTABLECIMIENTO',
            `Reemplazada por cambio a ${nuevoTipo.nombre}`,
            numero_ticket || 'CAMBIO-LIC',
            req.user.username,
            nowIso
          ]
        );
      }

      await pool.query(
        `INSERT INTO asignaciones_licencia (usuario_id, cupo_licencia_id, estado, numero_ticket, asignado_por, observaciones, fecha_alta)
         VALUES ($1, $2, 'ACTIVA', $3, $4, $5, $6)`,
        [userId, nuevoCupo.id, numero_ticket || 'CAMBIO-LIC', req.user.username, motivo || `Cambio a ${nuevoTipo.nombre}`, nowIso]
      );

      await pool.query(
        `INSERT INTO movimientos_licencia
         (tipo_movimiento, usuario_id, usuario_email, usuario_nombre, cupo_licencia_id, dominio_nombre, licencia_nombre, establecimiento_nombre, motivo, ticket_referencia, ejecutado_por, fecha_movimiento)
         VALUES ('ALTA', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          userId,
          user.email,
          user.nombre_completo,
          nuevoCupo.id,
          dom.dominio,
          nuevoTipo.nombre,
          est ? est.nombre : 'SIN ESTABLECIMIENTO',
          motivo || `Alta por cambio de licencia a ${nuevoTipo.nombre}`,
          numero_ticket || 'CAMBIO-LIC',
          req.user.username,
          nowIso
        ]
      );
    } else {
      const store = readLocalStore();
      if (asigAnterior && asigAnterior.estado === 'ACTIVA') {
        const targetAnt = store.asignaciones_licencia.find(a => a.id === asigAnterior.id);
        if (targetAnt) {
          targetAnt.estado = 'REVOCADA';
          targetAnt.fecha_baja = nowIso;
          targetAnt.motivo_baja = `Cambio de licencia hacia ${nuevoTipo.nombre}`;
        }
        const antCupo = store.cupos_licencia.find(c => c.id === asigAnterior.cupo_licencia_id) || {};
        const antTipo = store.tipos_licencia.find(t => t.id === antCupo.tipo_licencia_id) || {};
        const nextMov1 = store.movimientos_licencia.reduce((m, x) => Math.max(m, x.id || 0), 0) + 1;
        store.movimientos_licencia.unshift({
          id: nextMov1,
          tipo_movimiento: 'BAJA',
          usuario_id: userId,
          usuario_email: user.email,
          usuario_nombre: user.nombre_completo,
          cupo_licencia_id: antCupo.id,
          dominio_nombre: dom.dominio,
          licencia_nombre: antTipo.nombre,
          establecimiento_nombre: est ? est.nombre : 'SIN ESTABLECIMIENTO',
          motivo: `Reemplazada por cambio a ${nuevoTipo.nombre}`,
          ticket_referencia: numero_ticket || 'CAMBIO-LIC',
          ejecutado_por: req.user.username,
          fecha_movimiento: nowIso
        });
      }

      const nextAsigId = store.asignaciones_licencia.reduce((m, x) => Math.max(m, x.id || 0), 0) + 1;
      store.asignaciones_licencia.unshift({
        id: nextAsigId,
        usuario_id: userId,
        cupo_licencia_id: nuevoCupo.id,
        estado: 'ACTIVA',
        numero_ticket: numero_ticket || 'CAMBIO-LIC',
        asignado_por: req.user.username,
        observaciones: motivo || `Cambio a ${nuevoTipo.nombre}`,
        fecha_alta: nowIso,
        fecha_baja: null,
        motivo_baja: null
      });

      const nextMov2 = store.movimientos_licencia.reduce((m, x) => Math.max(m, x.id || 0), 0) + 1;
      store.movimientos_licencia.unshift({
        id: nextMov2,
        tipo_movimiento: 'ALTA',
        usuario_id: userId,
        usuario_email: user.email,
        usuario_nombre: user.nombre_completo,
        cupo_licencia_id: nuevoCupo.id,
        dominio_nombre: dom.dominio,
        licencia_nombre: nuevoTipo.nombre,
        establecimiento_nombre: est ? est.nombre : 'SIN ESTABLECIMIENTO',
        motivo: motivo || `Alta por cambio de licencia a ${nuevoTipo.nombre}`,
        ticket_referencia: numero_ticket || 'CAMBIO-LIC',
        ejecutado_por: req.user.username,
        fecha_movimiento: nowIso
      });
      writeLocalStore(store);
    }

    res.json({
      status: 'ok',
      message: `Licencia cambiada exitosamente a ${nuevoTipo.nombre}.`
    });
  } catch (err) {
    console.error('[CAMBIAR LICENCIA ERROR]:', err);
    res.status(500).json({ error: 'Error al cambiar la licencia.' });
  }
});

// ============================================================================
// ENDPOINTS DE REPORTES DE ALTAS Y BAJAS (/api/movimientos)
// ============================================================================
let movimientosMemCache = {
  version: -1,
  allJsonStr: '',
  allGzipBuf: null
};

app.get('/api/movimientos', requireAuth, async (req, res) => {
  try {
    const rawState = await getFullState();
    const restrictedSector = getRestrictedSector(req.user);
    const state = restrictedSector ? getScopedState(rawState, req.user) : rawState;
    const curVer = getStateVersion();
    const { tipo_movimiento, dominio, licencia, fecha_desde, fecha_hasta, search } = req.query;
    const hasFilters = Boolean(restrictedSector || tipo_movimiento || dominio || licencia || fecha_desde || fecha_hasta || search);
    const acceptEnc = String(req.headers['accept-encoding'] || '');

    if (!hasFilters && movimientosMemCache.version === curVer && movimientosMemCache.allJsonStr) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      if (acceptEnc.includes('gzip') && movimientosMemCache.allGzipBuf) {
        res.setHeader('Content-Encoding', 'gzip');
        return res.send(movimientosMemCache.allGzipBuf);
      }
      return res.send(movimientosMemCache.allJsonStr);
    }

    const dDesde = fecha_desde ? new Date(`${fecha_desde}T00:00:00`).getTime() : null;
    const dHasta = fecha_hasta ? new Date(`${fecha_hasta}T23:59:59`).getTime() : null;
    const q = search && String(search).trim() !== '' ? String(search).trim().toLowerCase() : '';

    let totalAltas = 0;
    let totalBajas = 0;
    let totalAjustes = 0;
    let totalMatch = 0;
    const sliced = [];
    const MAX_UI_MOVIMIENTOS = 1000;

    for (const m of state.movimientos_licencia) {
      if (tipo_movimiento && m.tipo_movimiento !== tipo_movimiento) continue;
      if (dominio && m.dominio_nombre !== dominio) continue;
      if (licencia && m.licencia_nombre !== licencia) continue;
      if (dDesde || dHasta) {
        const tMov = new Date(m.fecha_movimiento).getTime();
        if (dDesde && tMov < dDesde) continue;
        if (dHasta && tMov > dHasta) continue;
      }
      if (q) {
        const match =
          (m.usuario_email && m.usuario_email.toLowerCase().includes(q)) ||
          (m.usuario_nombre && m.usuario_nombre.toLowerCase().includes(q)) ||
          (m.establecimiento_nombre && m.establecimiento_nombre.toLowerCase().includes(q)) ||
          (m.motivo && m.motivo.toLowerCase().includes(q)) ||
          (m.ticket_referencia && m.ticket_referencia.toLowerCase().includes(q));
        if (!match) continue;
      }

      totalMatch++;
      if (m.tipo_movimiento === 'ALTA' || m.tipo_movimiento === 'CARGA_MASIVA') totalAltas++;
      else if (m.tipo_movimiento === 'BAJA') totalBajas++;
      else if (m.tipo_movimiento === 'AJUSTE_CUPO') totalAjustes++;

      if (sliced.length < MAX_UI_MOVIMIENTOS) {
        sliced.push(m);
      }
    }

    const payloadStr = JSON.stringify({
      movimientos: sliced,
      resumen: {
        total_registros: totalMatch,
        altas: totalAltas,
        bajas: totalBajas,
        ajustes: totalAjustes,
        balance_neto: totalAltas - totalBajas
      }
    });

    const gzipBuf = zlib.gzipSync(Buffer.from(payloadStr, 'utf8'));

    if (!hasFilters) {
      movimientosMemCache = {
        version: curVer,
        allJsonStr: payloadStr,
        allGzipBuf: gzipBuf
      };
    }

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (acceptEnc.includes('gzip')) {
      res.setHeader('Content-Encoding', 'gzip');
      return res.send(gzipBuf);
    }
    res.send(payloadStr);
  } catch (err) {
    console.error('[MOVIMIENTOS ERROR]:', err);
    res.status(500).json({ error: 'Error consultando bitácora de altas y bajas.' });
  }
});

// ============================================================================
// ENDPOINTS DEL MANTENEDOR DE USUARIOS DEL SISTEMA (/api/sistema-usuarios/*)
// ============================================================================
app.get('/api/sistema-usuarios', requireAuth, requireSystemAdmin, async (req, res) => {
  try {
    const state = await getFullState();
    const sanitized = state.usuarios_sistema.map(({ password_hash, ...rest }) => rest);
    res.json({
      usuarios_sistema: sanitized,
      auditoria: state.auditoria_accesos.slice(0, 100)
    });
  } catch (err) {
    console.error('[GET SISTEMA USUARIOS ERROR]:', err);
    res.status(500).json({ error: 'Error cargando usuarios del sistema.' });
  }
});

app.post('/api/sistema-usuarios', requireAuth, requireSystemAdmin, async (req, res) => {
  try {
    const {
      username,
      nombre_completo,
      email,
      cargo,
      password,
      rol_acceso,
      ambito,
      establecimiento_id,
      debe_cambiar_clave
    } = req.body;
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1';

    if (!username || !nombre_completo || !email || !password || !rol_acceso || !ambito) {
      return res.status(400).json({ error: 'Todos los campos principales son obligatorios.' });
    }

    const rolesValidos = ['ADMIN_SISTEMA', 'GESTOR', 'VISUALIZADOR', 'SOLICITANTE_SALUD', 'APROBADOR_SALUD'];
    const ambitosValidos = ['GLOBAL', 'ADMINISTRACION', 'EDUCACION', 'SALUD'];

    if (!rolesValidos.includes(rol_acceso)) {
      return res.status(400).json({ error: 'Nivel de acceso inválido.' });
    }
    if (!ambitosValidos.includes(ambito)) {
      return res.status(400).json({ error: 'Perfil sectorial inválido.' });
    }
    const estIdFinal = establecimiento_id ? Number(establecimiento_id) : null;

    const valPass = validateStrongPassword(password);
    if (!valPass.valid) {
      return res.status(400).json({ error: valPass.message });
    }

    const cleanUsername = String(username).trim().toLowerCase();
    const state = await getFullState();
    if (state.usuarios_sistema.some(u => u.username.toLowerCase() === cleanUsername)) {
      return res.status(409).json({ error: `El nombre de usuario '${cleanUsername}' ya se encuentra registrado.` });
    }

    const hash = await bcrypt.hash(String(password), 12);
    const nowIso = new Date().toISOString();
    const pool = getPool();

    if (isPgAvailable() && pool) {
      await pool.query(
        `INSERT INTO usuarios_sistema
         (username, nombre_completo, email, cargo, password_hash, rol_acceso, ambito, establecimiento_id, debe_cambiar_clave, activo, intentos_fallidos, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE, 0, $10)`,
        [
          cleanUsername,
          String(nombre_completo).trim(),
          String(email).trim().toLowerCase(),
          cargo || '',
          hash,
          rol_acceso,
          ambito,
          estIdFinal,
          debe_cambiar_clave !== false,
          nowIso
        ]
      );
    } else {
      const store = readLocalStore();
      const nextId = store.usuarios_sistema.reduce((m, x) => Math.max(m, x.id || 0), 0) + 1;
      store.usuarios_sistema.push({
        id: nextId,
        username: cleanUsername,
        nombre_completo: String(nombre_completo).trim(),
        email: String(email).trim().toLowerCase(),
        cargo: cargo || '',
        password_hash: hash,
        rol_acceso,
        ambito,
        establecimiento_id: estIdFinal,
        debe_cambiar_clave: debe_cambiar_clave !== false,
        activo: true,
        intentos_fallidos: 0,
        bloqueado_hasta: null,
        ultimo_acceso: null,
        created_at: nowIso
      });
      writeLocalStore(store);
    }

    await registrarAuditoria(
      req.user.username,
      'CREAR_USUARIO_SISTEMA',
      ip,
      true,
      `Creado usuario '${cleanUsername}' con perfil ${ambito} y rol ${rol_acceso}`
    );

    res.status(201).json({
      status: 'ok',
      message: `Usuario del sistema '${cleanUsername}' creado exitosamente.`
    });
  } catch (err) {
    console.error('[CREATE SISTEMA USUARIO ERROR]:', err);
    res.status(500).json({ error: 'Error al crear el usuario del sistema.' });
  }
});

app.put('/api/sistema-usuarios/:id', requireAuth, requireSystemAdmin, async (req, res) => {
  try {
    const targetId = Number(req.params.id);
    const { nombre_completo, email, cargo, rol_acceso, ambito, establecimiento_id, activo, desbloquear } = req.body;
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1';

    const state = await getFullState();
    const target = state.usuarios_sistema.find(u => u.id === targetId);
    if (!target) {
      return res.status(404).json({ error: 'Usuario del sistema no encontrado.' });
    }

    if (target.id === req.user.id && activo === false) {
      return res.status(400).json({ error: 'No puede desactivar su propia cuenta de administrador en sesión.' });
    }

    const estIdUpdated =
      establecimiento_id !== undefined
        ? establecimiento_id
          ? Number(establecimiento_id)
          : null
        : target.establecimiento_id || null;

    const pool = getPool();
    if (isPgAvailable() && pool) {
      await pool.query(
        `UPDATE usuarios_sistema
         SET nombre_completo = $1, email = $2, cargo = $3, rol_acceso = $4, ambito = $5, establecimiento_id = $6, activo = $7,
             intentos_fallidos = CASE WHEN $8 = TRUE THEN 0 ELSE intentos_fallidos END,
             bloqueado_hasta = CASE WHEN $8 = TRUE THEN NULL ELSE bloqueado_hasta END
         WHERE id = $9`,
        [
          nombre_completo ?? target.nombre_completo,
          email ?? target.email,
          cargo ?? target.cargo,
          rol_acceso ?? target.rol_acceso,
          ambito ?? target.ambito,
          estIdUpdated,
          activo !== undefined ? Boolean(activo) : target.activo,
          Boolean(desbloquear),
          targetId
        ]
      );
    } else {
      const store = readLocalStore();
      const row = store.usuarios_sistema.find(u => u.id === targetId);
      if (row) {
        row.nombre_completo = nombre_completo ?? row.nombre_completo;
        row.email = email ?? row.email;
        row.cargo = cargo ?? row.cargo;
        row.rol_acceso = rol_acceso ?? row.rol_acceso;
        row.ambito = ambito ?? row.ambito;
        row.establecimiento_id = estIdUpdated;
        if (activo !== undefined) row.activo = Boolean(activo);
        if (desbloquear) {
          row.intentos_fallidos = 0;
          row.bloqueado_hasta = null;
        }
        writeLocalStore(store);
      }
    }

    await registrarAuditoria(
      req.user.username,
      'EDITAR_USUARIO_SISTEMA',
      ip,
      true,
      `Actualizado usuario '${target.username}' -> Perfil: ${ambito ?? target.ambito}, Rol: ${rol_acceso ?? target.rol_acceso}, Activo: ${activo ?? target.activo}`
    );

    res.json({ status: 'ok', message: 'Usuario del sistema actualizado exitosamente.' });
  } catch (err) {
    console.error('[UPDATE SISTEMA USUARIO ERROR]:', err);
    res.status(500).json({ error: 'Error al actualizar el usuario del sistema.' });
  }
});

app.delete('/api/sistema-usuarios/:id', requireAuth, requireSystemAdmin, async (req, res) => {
  try {
    const targetId = Number(req.params.id);
    const ip = String(req.headers['x-forwarded-for'] || req.ip || req.socket.remoteAddress || '127.0.0.1')
      .split(',')[0]
      .trim();

    const state = await getFullState();
    const target = state.usuarios_sistema.find(u => u.id === targetId);
    if (!target) {
      return res.status(404).json({ error: 'Usuario del sistema no encontrado.' });
    }

    if (target.id === req.user.id) {
      return res.status(400).json({ error: 'Por seguridad, no puede eliminar su propia cuenta de administrador en sesión.' });
    }

    const pool = getPool();
    if (isPgAvailable() && pool) {
      await pool.query('DELETE FROM usuarios_sistema WHERE id = $1', [targetId]);
    }
    const store = readLocalStore();
    if (Array.isArray(store.usuarios_sistema)) {
      store.usuarios_sistema = store.usuarios_sistema.filter(u => u.id !== targetId);
      writeLocalStore(store);
    }

    await registrarAuditoria(
      req.user.username,
      'ELIMINAR_USUARIO_SISTEMA',
      ip,
      true,
      `Eliminado usuario del sistema '${target.username}' (${target.nombre_completo})`
    );

    res.json({
      status: 'ok',
      message: `Usuario '${target.username}' eliminado permanentemente del sistema.`
    });
  } catch (err) {
    console.error('[DELETE SISTEMA USUARIO ERROR]:', err);
    res.status(500).json({ error: 'Error al eliminar el usuario del sistema.' });
  }
});

// Reseteo Seguro de Contraseña en el Mantenedor de Usuarios
app.post('/api/sistema-usuarios/:id/reset-password', requireAuth, requireSystemAdmin, async (req, res) => {
  try {
    const targetId = Number(req.params.id);
    const { nuevaPassword, generarAutomatica, forzarCambio, enviarCorreo, correoDestino, adjuntarManual } = req.body;
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1';

    const state = await getFullState();
    const target = state.usuarios_sistema.find(u => u.id === targetId);
    if (!target) {
      return res.status(404).json({ error: 'Usuario del sistema no encontrado.' });
    }

    const passwordFinal = generarAutomatica ? generateStrongPassword(12) : String(nuevaPassword || '');
    const validation = validateStrongPassword(passwordFinal);
    if (!validation.valid) {
      return res.status(400).json({ error: validation.message });
    }

    const hash = await bcrypt.hash(passwordFinal, 12);
    const debeCambiar = forzarCambio !== false;
    const pool = getPool();

    if (isPgAvailable() && pool) {
      await pool.query(
        `UPDATE usuarios_sistema
         SET password_hash = $1, debe_cambiar_clave = $2, intentos_fallidos = 0, bloqueado_hasta = NULL
         WHERE id = $3`,
        [hash, debeCambiar, targetId]
      );
    } else {
      const store = readLocalStore();
      const row = store.usuarios_sistema.find(u => u.id === targetId);
      if (row) {
        row.password_hash = hash;
        row.debe_cambiar_clave = debeCambiar;
        row.intentos_fallidos = 0;
        row.bloqueado_hasta = null;
        writeLocalStore(store);
      }
    }

    await registrarAuditoria(
      req.user.username,
      'RESETEO_CLAVE_ADMIN',
      ip,
      true,
      `Contraseña reseteada para '${target.username}' (Cambio obligatorio al iniciar: ${debeCambiar ? 'SÍ' : 'NO'})`
    );

    // Envío opcional (por defecto activo) de correo con credenciales temporales e instrucciones
    let correoEnviado = false;
    let correoError = null;
    const destinoRaw = String(correoDestino || target.email || target.username || '').trim();
    const shouldSendMail = enviarCorreo !== false;
    if (shouldSendMail && destinoRaw.includes('@')) {
      try {
        const appUrl = process.env.APP_PUBLIC_URL || 'https://licencias365.cmds.cl/login';

        const manualPdfPath = path.join(__dirname, 'assets', 'Manual_Usuario_Solicitante_Salud_CMDS.pdf');
        const manualExiste = Boolean(adjuntarManual) && fs.existsSync(manualPdfPath);
        const manualBuffer = manualExiste ? fs.readFileSync(manualPdfPath) : undefined;
        const ccBackup = destinoRaw.toLowerCase() === 'informatica@cmds.cl' ? [] : ['informatica@cmds.cl'];

        const htmlBody = `
          <div style="font-family:Segoe UI,Arial,sans-serif;color:#1e293b;max-width:640px;line-height:1.55;">
            <div style="background:#016098;color:#ffffff;padding:18px 22px;border-radius:10px 10px 0 0;">
              <h2 style="margin:0;font-size:18px;">${manualExiste ? 'Credenciales de Acceso y Manual de Usuario' : 'Credenciales de Acceso'} — Sistema Control Licencias M365</h2>
              <p style="margin:4px 0 0;font-size:12px;opacity:0.9;">Corporación Municipal de Desarrollo Social (CMDS Antofagasta)</p>
            </div>
            <div style="border:1px solid #e2e8f0;border-top:none;padding:22px;border-radius:0 0 10px 10px;">
              <p style="margin-top:0;">Estimado/a <strong>${target.nombre_completo || target.username}</strong>:</p>
              <p>Se ha generado una <strong>nueva contraseña temporal</strong> para su acceso al <strong>Sistema de Control de Licencias Microsoft 365 CMDS</strong>.</p>
              <div style="background:#f8fafc;border:1px solid #cbd5e1;border-left:4px solid #016098;padding:14px 18px;border-radius:8px;margin:16px 0;">
                <div style="font-size:13px;margin-bottom:6px;"><strong>Enlace de acceso:</strong> <a href="${appUrl}" style="color:#016098;font-weight:bold;">${appUrl}</a></div>
                <div style="font-size:13px;margin-bottom:6px;"><strong>Usuario:</strong> <code style="background:#e2e8f0;padding:2px 6px;border-radius:4px;font-size:13px;">${target.username}</code></div>
                <div style="font-size:13px;"><strong>Contraseña temporal:</strong> <code style="background:#fef3c7;color:#92400e;padding:3px 8px;border-radius:4px;font-size:14px;font-weight:bold;">${passwordFinal}</code></div>
              </div>
              <p style="font-weight:bold;color:#016098;margin-bottom:6px;">Instrucciones para ingresar:</p>
              <ol style="padding-left:20px;margin-top:0;font-size:13px;">
                <li>Abra su navegador e ingrese a <a href="${appUrl}" style="color:#016098;">${appUrl}</a>.</li>
                <li>Escriba su <strong>Usuario</strong> y pegue exactamente la <strong>Contraseña temporal</strong> (sin espacios adicionales).</li>
                ${
                  debeCambiar
                    ? '<li>Por seguridad, en este primer acceso el sistema le solicitará <strong>crear una contraseña personal nueva</strong> (mínimo 10 caracteres, combinando mayúsculas, minúsculas, números y un símbolo como <code>!@#$%</code>).</li>'
                    : '<li>Una vez dentro, podrá cambiar su contraseña personal cuando lo estime conveniente.</li>'
                }
              </ol>
              ${
                manualExiste
                  ? `<div style="background:#ecfdf5;border:1px solid #a7f3d0;color:#065f46;padding:12px 15px;border-radius:8px;font-size:12.5px;margin-top:14px;">
                      <strong>Manual de Usuario adjunto (PDF):</strong> Se adjunta el archivo <strong>Manual_Usuario_Solicitante_Salud_CMDS.pdf</strong> con la guía paso a paso de las <strong>3 funcionalidades principales</strong> ya disponibles en la plataforma:
                      <ul style="margin:6px 0 0;padding-left:18px;">
                        <li><strong>Solicitud de nueva cuenta</strong> institucional (ingreso manual o carga masiva Excel).</li>
                        <li><strong>Eliminación / liberación de cuenta</strong> y licencia de funcionarios salientes.</li>
                        <li><strong>Traslado de cuenta</strong> entre establecimientos de Salud conservando correo y licencia.</li>
                      </ul>
                    </div>`
                  : ''
              }
              <p style="font-size:12px;color:#64748b;margin-top:18px;border-top:1px solid #e2e8f0;padding-top:12px;">
                Si usted no solicitó este restablecimiento o presenta inconvenientes para ingresar, favor contactar al Departamento de Informática CMDS.<br/>
                <em>Mensaje enviado automáticamente desde informatica@cmds.cl</em>
              </p>
            </div>
          </div>`;

        await sendGraphMailWithAttachment({
          toEmails: [destinoRaw],
          ccEmails: ccBackup,
          subject: `[CMDS] ${manualExiste ? 'Credenciales de acceso y Manual de Usuario' : 'Credenciales de acceso'} — Sistema Control de Licencias M365`,
          htmlBody,
          attachmentName: manualExiste ? 'Manual_Usuario_Solicitante_Salud_CMDS.pdf' : undefined,
          attachmentBuffer: manualBuffer,
          attachmentContentType: manualExiste ? 'application/pdf' : undefined
        });
        correoEnviado = true;
      } catch (mailErr) {
        correoError = mailErr.message || 'Error enviando correo vía Microsoft Graph';
        console.warn('[RESET PASSWORD MAIL ERROR]:', correoError);
      }
    }

    res.json({
      status: 'ok',
      message: correoEnviado
        ? `Contraseña de '${target.username}' reseteada y enviada por correo a ${destinoRaw}.`
        : `Contraseña de '${target.username}' reseteada exitosamente.${correoError ? ` (Aviso: no se pudo enviar correo: ${correoError})` : ''}`,
      passwordTemporal: passwordFinal,
      debe_cambiar_clave: debeCambiar,
      correoEnviado,
      correoDestino: destinoRaw,
      correoError
    });
  } catch (err) {
    console.error('[RESET PASSWORD ERROR]:', err);
    res.status(500).json({ error: 'Error al resetear la contraseña.' });
  }
});

app.get('/api/sistema-usuarios/generar-clave', requireAuth, requireSystemAdmin, (req, res) => {
  res.json({ password: generateStrongPassword(12) });
});

// ============================================================================
// ENDPOINTS DE CATÁLOGOS Y MANTENEDORES (/api/catalogos/*)
// ============================================================================
app.get('/api/catalogos', requireAuth, async (req, res) => {
  try {
    const state = getScopedState(await getFullState(), req.user);
    res.json({
      dominios: state.dominios,
      tipos_licencia: state.tipos_licencia,
      cupos_licencia: state.cupos_licencia,
      establecimientos: state.establecimientos
    });
  } catch (err) {
    res.status(500).json({ error: 'Error obteniendo catálogos.' });
  }
});

app.post('/api/catalogos/establecimientos', requireAuth, requireWriteAccess, async (req, res) => {
  try {
    const { codigo_unidad, cenco, nombre, sector, dominio_sugerido } = req.body;
    if (!codigo_unidad || !nombre || !sector || !dominio_sugerido) {
      return res.status(400).json({ error: 'Código de unidad, nombre, sector y dominio sugerido son requeridos.' });
    }
    const state = await getFullState();
    if (state.establecimientos.some(e => e.codigo_unidad === Number(codigo_unidad))) {
      return res.status(409).json({ error: `Ya existe una unidad con el código ${codigo_unidad}.` });
    }

    const pool = getPool();
    if (isPgAvailable() && pool) {
      await pool.query(
        `INSERT INTO establecimientos (codigo_unidad, cenco, nombre, sector, dominio_sugerido)
         VALUES ($1, $2, $3, $4, $5)`,
        [Number(codigo_unidad), cenco ? Number(cenco) : null, String(nombre).trim().toUpperCase(), sector, dominio_sugerido]
      );
    } else {
      const store = readLocalStore();
      const nextId = store.establecimientos.reduce((m, x) => Math.max(m, x.id || 0), 0) + 1;
      store.establecimientos.push({
        id: nextId,
        codigo_unidad: Number(codigo_unidad),
        cenco: cenco ? Number(cenco) : null,
        nombre: String(nombre).trim().toUpperCase(),
        sector,
        dominio_sugerido
      });
      writeLocalStore(store);
    }

    res.status(201).json({ status: 'ok', message: 'Establecimiento / Unidad agregado exitosamente.' });
  } catch (err) {
    res.status(500).json({ error: 'Error creando establecimiento.' });
  }
});

app.put('/api/catalogos/establecimientos/:id', requireAuth, requireWriteAccess, async (req, res) => {
  try {
    const estId = Number(req.params.id);
    const { codigo_unidad, cenco, nombre, sector, dominio_sugerido } = req.body;
    const state = await getFullState();
    const target = state.establecimientos.find(e => e.id === estId);
    if (!target) {
      return res.status(404).json({ error: 'Establecimiento no encontrado.' });
    }

    const pool = getPool();
    if (isPgAvailable() && pool) {
      await pool.query(
        `UPDATE establecimientos
         SET codigo_unidad = $1, cenco = $2, nombre = $3, sector = $4, dominio_sugerido = $5
         WHERE id = $6`,
        [
          codigo_unidad ? Number(codigo_unidad) : target.codigo_unidad,
          cenco !== undefined && cenco !== '' ? Number(cenco) : target.cenco,
          nombre ? String(nombre).trim().toUpperCase() : target.nombre,
          sector || target.sector,
          dominio_sugerido || target.dominio_sugerido,
          estId
        ]
      );
    } else {
      const store = readLocalStore();
      const row = store.establecimientos.find(e => e.id === estId);
      if (row) {
        if (codigo_unidad) row.codigo_unidad = Number(codigo_unidad);
        if (cenco !== undefined) row.cenco = cenco !== '' ? Number(cenco) : null;
        if (nombre) row.nombre = String(nombre).trim().toUpperCase();
        if (sector) row.sector = sector;
        if (dominio_sugerido) row.dominio_sugerido = dominio_sugerido;
        writeLocalStore(store);
      }
    }

    res.json({ status: 'ok', message: 'Establecimiento actualizado correctamente.' });
  } catch (err) {
    res.status(500).json({ error: 'Error actualizando establecimiento.' });
  }
});

// ============================================================================
// ENDPOINTS DE IMPORTACIÓN Y EXPORTACIÓN EXCEL (.XLSX)
// ============================================================================
app.get('/api/import-export/plantilla', requireAuth, async (req, res) => {
  try {
    const state = await getFullState();
    const wb = XLSX.utils.book_new();

    const ejemplos = [
      {
        RUT: '15.234.567-8',
        Nombres: 'Juan Alberto',
        Apellidos: 'Pérez González',
        Email: 'jperez@cmds.cl',
        Dominio: 'cmds.cl',
        Codigo_Licencia_SKU: 'O365_E3',
        Codigo_Unidad: 350,
        Cargo: 'Analista Contable',
        Departamento: 'DAF',
        Ticket_Referencia: 'CARGA-2026'
      },
      {
        RUT: '16.876.543-2',
        Nombres: 'Claudia Andrea',
        Apellidos: 'Soto Ramírez',
        Email: 'csoto@cmds-salud.cl',
        Dominio: 'cmds-salud.cl',
        Codigo_Licencia_SKU: 'O365_E3',
        Codigo_Unidad: 605,
        Cargo: 'Enfermera Clínica',
        Departamento: 'CESFAM Norte',
        Ticket_Referencia: 'CARGA-2026'
      },
      {
        RUT: '17.345.678-9',
        Nombres: 'Pedro Ignacio',
        Apellidos: 'Araya Morales',
        Email: 'paraya@cmds-educacion.cl',
        Dominio: 'cmds-educacion.cl',
        Codigo_Licencia_SKU: 'O365_A3_FACULTY',
        Codigo_Unidad: 12,
        Cargo: 'Docente Lenguaje',
        Departamento: 'Liceo A-12',
        Ticket_Referencia: 'CARGA-2026'
      }
    ];

    const wsUsuarios = XLSX.utils.json_to_sheet(ejemplos);
    wsUsuarios['!cols'] = [
      { wch: 15 }, { wch: 20 }, { wch: 22 }, { wch: 30 }, { wch: 20 },
      { wch: 22 }, { wch: 15 }, { wch: 25 }, { wch: 22 }, { wch: 18 }
    ];
    XLSX.utils.book_append_sheet(wb, wsUsuarios, 'CARGA_USUARIOS_M365');

    const catLicencias = state.cupos_licencia.map(c => {
      const dom = state.dominios.find(d => d.id === c.dominio_id) || {};
      const tipo = state.tipos_licencia.find(t => t.id === c.tipo_licencia_id) || {};
      return {
        Dominio: dom.dominio,
        Codigo_Licencia_SKU: tipo.codigo_sku,
        Nombre_Licencia_Microsoft_365: tipo.nombre,
        Categoria: tipo.categoria,
        Cupo_Total: c.total_licencias
      };
    });
    const wsLic = XLSX.utils.json_to_sheet(catLicencias);
    wsLic['!cols'] = [{ wch: 20 }, { wch: 22 }, { wch: 48 }, { wch: 16 }, { wch: 14 }];
    XLSX.utils.book_append_sheet(wb, wsLic, 'CATALOGO_LICENCIAS');

    const catEst = state.establecimientos.map(e => ({
      Codigo_Unidad: e.codigo_unidad,
      Centro_Costo: e.cenco || '',
      Nombre_Establecimiento_Unidad: e.nombre,
      Sector: e.sector,
      Dominio_Sugerido: e.dominio_sugerido
    }));
    const wsEst = XLSX.utils.json_to_sheet(catEst);
    wsEst['!cols'] = [{ wch: 15 }, { wch: 15 }, { wch: 45 }, { wch: 18 }, { wch: 20 }];
    XLSX.utils.book_append_sheet(wb, wsEst, 'CATALOGO_89_UNIDADES_CMDS');

    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Disposition', 'attachment; filename="Plantilla_Carga_Licencias_M365_CMDS.xlsx"');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(buffer);
  } catch (err) {
    console.error('[PLANTILLA ERROR]:', err);
    res.status(500).json({ error: 'Error generando plantilla Excel.' });
  }
});

// Asignación Masiva de Licencia a un Conjunto de Usuarios (ej. Nómina Salud @cmds-salud.cl)
app.post('/api/usuarios/asignar-licencia-masiva', requireAuth, requireWriteAccess, async (req, res) => {
  try {
    const { usuario_ids, cupo_licencia_id, numero_ticket, observaciones } = req.body;
    if (!Array.isArray(usuario_ids) || usuario_ids.length === 0 || !cupo_licencia_id) {
      return res.status(400).json({ error: 'Debe seleccionar al menos un usuario y un pool de licencia.' });
    }

    const state = await getFullState();
    const cupo = state.cupos_licencia.find(c => c.id === Number(cupo_licencia_id));
    if (!cupo) {
      return res.status(404).json({ error: 'El pool de licencia seleccionado no existe.' });
    }

    const dom = state.dominios.find(d => d.id === cupo.dominio_id) || {};
    const tipo = state.tipos_licencia.find(t => t.id === cupo.tipo_licencia_id) || {};

    if (!canManageSector(req.user, dom.sector)) {
      return res.status(403).json({
        error: `Su perfil (${req.user.ambito}) no tiene permisos para asignar licencias del dominio @${dom.dominio}.`
      });
    }

    const userById = new Map(state.usuarios_m365.map(u => [u.id, u]));
    const estById = new Map(state.establecimientos.map(e => [e.id, e]));
    const activeAsigsByUserCupo = new Set(
      state.asignaciones_licencia
        .filter(a => a.estado === 'ACTIVA' && a.cupo_licencia_id === cupo.id)
        .map(a => a.usuario_id)
    );

    let asignadasActuales = state.asignaciones_licencia.filter(
      a => a.cupo_licencia_id === cupo.id && a.estado === 'ACTIVA'
    ).length;

    const candidatos = [];
    for (const rawId of usuario_ids) {
      const u = userById.get(Number(rawId));
      if (!u) continue;
      if (u.dominio_id !== cupo.dominio_id) continue;
      if (activeAsigsByUserCupo.has(u.id)) continue;
      if (asignadasActuales + candidatos.length >= cupo.total_licencias) break;
      candidatos.push(u);
    }

    if (candidatos.length === 0) {
      return res.status(400).json({
        error: 'Ninguno de los usuarios seleccionados es elegible (ya poseen esta licencia, pertenecen a otro dominio o no hay cupo disponible).'
      });
    }

    const nowIso = new Date().toISOString();
    const ticket = numero_ticket || 'ALTA-MASIVA';
    const glosa = observaciones || `Asignación masiva de licencia ${tipo.nombre}`;
    const pool = getPool();

    if (isPgAvailable() && pool) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const u of candidatos) {
          const est = estById.get(u.establecimiento_id);
          await client.query(
            `INSERT INTO asignaciones_licencia (usuario_id, cupo_licencia_id, estado, numero_ticket, asignado_por, observaciones, fecha_alta)
             VALUES ($1, $2, 'ACTIVA', $3, $4, $5, $6)`,
            [u.id, cupo.id, ticket, req.user.username, glosa, nowIso]
          );
          await client.query(
            `INSERT INTO movimientos_licencia
             (tipo_movimiento, usuario_id, usuario_email, usuario_nombre, cupo_licencia_id, dominio_nombre, licencia_nombre, establecimiento_nombre, motivo, ticket_referencia, ejecutado_por, fecha_movimiento)
             VALUES ('ALTA', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            [
              u.id,
              u.email,
              u.nombre_completo,
              cupo.id,
              dom.dominio,
              tipo.nombre,
              est ? est.nombre : 'SIN ESTABLECIMIENTO',
              glosa,
              ticket,
              req.user.username,
              nowIso
            ]
          );
        }
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    } else {
      const store = readLocalStore();
      let nextAsigId = store.asignaciones_licencia.reduce((m, x) => Math.max(m, x.id || 0), 0) + 1;
      let nextMovId = store.movimientos_licencia.reduce((m, x) => Math.max(m, x.id || 0), 0) + 1;
      for (const u of candidatos) {
        const est = estById.get(u.establecimiento_id);
        store.asignaciones_licencia.unshift({
          id: nextAsigId++,
          usuario_id: u.id,
          cupo_licencia_id: cupo.id,
          estado: 'ACTIVA',
          numero_ticket: ticket,
          asignado_por: req.user.username,
          observaciones: glosa,
          fecha_alta: nowIso,
          fecha_baja: null,
          motivo_baja: null
        });
        store.movimientos_licencia.unshift({
          id: nextMovId++,
          tipo_movimiento: 'ALTA',
          usuario_id: u.id,
          usuario_email: u.email,
          usuario_nombre: u.nombre_completo,
          cupo_licencia_id: cupo.id,
          dominio_nombre: dom.dominio,
          licencia_nombre: tipo.nombre,
          establecimiento_nombre: est ? est.nombre : 'SIN ESTABLECIMIENTO',
          motivo: glosa,
          ticket_referencia: ticket,
          ejecutado_por: req.user.username,
          fecha_movimiento: nowIso
        });
      }
      writeLocalStore(store);
    }

    res.json({
      status: 'ok',
      message: `Se asignó exitosamente la licencia ${tipo.nombre} (@${dom.dominio}) a ${candidatos.length} usuario(s).`,
      asignados: candidatos.length
    });
  } catch (err) {
    console.error('[ASIGNACION MASIVA ERROR]:', err);
    res.status(500).json({ error: 'Error ejecutando la asignación masiva de licencias.' });
  }
});

app.post('/api/import-export/usuarios', requireAuth, requireWriteAccess, upload.single('archivo'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Debe adjuntar un archivo Excel (.xlsx) o CSV.' });
    }

    const ext = path.extname(req.file.originalname || '').toLowerCase();
    if (!['.xlsx', '.xls', '.csv'].includes(ext)) {
      return res.status(400).json({
        error: 'Formato de archivo no permitido por política de seguridad. Solo se aceptan archivos .xlsx, .xls o .csv.'
      });
    }

    const wb = XLSX.read(req.file.buffer, { type: 'buffer' });
    const state = await getFullState();
    const pool = getPool();

    // Si el archivo tiene el formato exportado por nuestro sistema (columna Correo_M365), ejecutar Actualización Masiva
    if (isExportedNominaWorkbook(XLSX, wb)) {
      const upd = await bulkUpdateFromExportedNomina({
        XLSX,
        wb,
        state,
        pool,
        isPg: isPgAvailable(),
        readLocalStore,
        writeLocalStore
      });
      invalidateStateCache();
      return res.json({
        status: 'ok',
        message: `Actualización masiva completada: ${upd.actualizados} cuenta(s) actualizadas por Correo M365, ${upd.omitidos} fila(s) omitidas.`,
        resumen: {
          creados: 0,
          actualizados: upd.actualizados,
          asignados: 0,
          omitidos: upd.omitidos,
          errores: upd.errores.slice(0, 30)
        }
      });
    }

    const parsed = parseWorkbookToNormalizedUsers(XLSX, wb, state);
    if (!parsed.registrosNormalizados || parsed.registrosNormalizados.length === 0) {
      return res.status(400).json({
        error: 'El archivo seleccionado no contiene filas válidas para importar.',
        detalles: parsed.errores.slice(0, 20)
      });
    }

    const result = await bulkImportNormalizedUsers({
      registrosNormalizados: parsed.registrosNormalizados,
      state,
      pool,
      isPg: isPgAvailable(),
      readLocalStore,
      writeLocalStore,
      operatorUsername: req.user.username,
      canManageSectorFn: canManageSector,
      operatorUser: req.user
    });

    const totalOmitidos = parsed.omitidos + result.omitidos;
    const allErrors = [...parsed.errores, ...result.errores];

    res.json({
      status: 'ok',
      message: `Proceso finalizado: ${result.creados} usuario(s) creados, ${result.asignados} licencia(s) asignadas, ${totalOmitidos} fila(s) omitidas o ya existentes.`,
      resumen: {
        creados: result.creados,
        asignados: result.asignados,
        omitidos: totalOmitidos,
        errores: allErrors.slice(0, 30)
      }
    });
  } catch (err) {
    console.error('[IMPORT EXCEL ERROR]:', err);
    res.status(500).json({ error: 'Error procesando el archivo Excel/CSV.' });
  }
});

app.get('/api/import-export/exportar-usuarios', requireAuth, async (req, res) => {
  try {
    const state = getScopedState(await getFullState(), req.user);
    const domById = new Map(state.dominios.map(d => [d.id, d]));
    const estById = new Map(state.establecimientos.map(e => [e.id, e]));
    const cupoById = new Map(state.cupos_licencia.map(c => [c.id, c]));
    const tipoById = new Map(state.tipos_licencia.map(t => [t.id, t]));

    const licActivasByUser = new Map();
    for (const a of state.asignaciones_licencia) {
      if (a.estado !== 'ACTIVA') continue;
      const cupo = cupoById.get(a.cupo_licencia_id) || {};
      const tipo = tipoById.get(cupo.tipo_licencia_id) || {};
      if (!licActivasByUser.has(a.usuario_id)) {
        licActivasByUser.set(a.usuario_id, []);
      }
      if (tipo.nombre) {
        licActivasByUser.get(a.usuario_id).push(tipo.nombre);
      }
    }

    const rows = state.usuarios_m365.map(u => {
      const dom = domById.get(u.dominio_id) || {};
      const est = estById.get(u.establecimiento_id) || {};
      const activas = (licActivasByUser.get(u.id) || []).join(' + ');

      return {
        ID: u.id,
        RUT: u.rut || '',
        Nombre_Completo: u.nombre_completo,
        Correo_M365: u.email,
        Correo_Alias_Migracion: u.email_alias || '',
        Dominio: dom.dominio || '',
        Sector: dom.sector || '',
        Establecimiento_Unidad: est.nombre || 'SIN ESTABLECIMIENTO',
        Cargo: u.cargo || '',
        Departamento: u.departamento || '',
        Tipo_Usuario: u.tipo_usuario,
        Licencias_Activas: activas || 'SIN LICENCIA ACTIVA',
        Estado_Cuenta: u.estado_cuenta,
        Inicio_Sesion_Bloqueado: u.cuenta_bloqueada ? 'SI' : 'NO',
        Fecha_Registro: u.created_at ? new Date(u.created_at).toLocaleDateString('es-CL') : ''
      };
    });

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [
      { wch: 6 }, { wch: 15 }, { wch: 30 }, { wch: 32 }, { wch: 30 }, { wch: 18 }, { wch: 16 },
      { wch: 38 }, { wch: 24 }, { wch: 22 }, { wch: 15 }, { wch: 38 }, { wch: 14 }, { wch: 24 }, { wch: 15 }
    ];
    XLSX.utils.book_append_sheet(wb, ws, 'NOMINA_USUARIOS_M365');

    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Disposition', 'attachment; filename="Nomina_Usuarios_Licencias_M365_CMDS.xlsx"');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(buffer);
  } catch (err) {
    res.status(500).json({ error: 'Error exportando nómina de usuarios.' });
  }
});

app.get('/api/import-export/exportar-movimientos', requireAuth, async (req, res) => {
  try {
    const state = getScopedState(await getFullState(), req.user);
    const rows = state.movimientos_licencia.map(m => ({
      ID: m.id,
      Fecha_Hora: m.fecha_movimiento ? new Date(m.fecha_movimiento).toLocaleString('es-CL') : '',
      Tipo_Movimiento: m.tipo_movimiento,
      Correo_Usuario: m.usuario_email,
      Nombre_Usuario: m.usuario_nombre,
      Dominio: m.dominio_nombre,
      Licencia_Microsoft_365: m.licencia_nombre,
      Establecimiento_Unidad: m.establecimiento_nombre,
      Motivo_Detalle: m.motivo,
      Ticket_Referencia: m.ticket_referencia,
      Ejecutado_Por: m.ejecutado_por
    }));

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [
      { wch: 6 }, { wch: 20 }, { wch: 18 }, { wch: 30 }, { wch: 28 }, { wch: 18 },
      { wch: 40 }, { wch: 36 }, { wch: 38 }, { wch: 18 }, { wch: 24 }
    ];
    XLSX.utils.book_append_sheet(wb, ws, 'REPORTE_ALTAS_Y_BAJAS');

    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Disposition', 'attachment; filename="Reporte_Altas_Bajas_Licencias_M365_CMDS.xlsx"');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(buffer);
  } catch (err) {
    res.status(500).json({ error: 'Error exportando reporte de altas y bajas.' });
  }
});

// ============================================================================
// ENDPOINTS DE SINCRONIZACIÓN AUTOMÁTICA CON MICROSOFT 365 (GRAPH API / ENTRA ID)
// ============================================================================
app.get('/api/m365-sync/status', requireAuth, async (req, res) => {
  try {
    const [config, historial] = await Promise.all([
      getSyncConfig(),
      getSyncHistory(20)
    ]);

    res.json({
      config: {
        tenant_id: config.tenant_id || '',
        client_id: config.client_id || '',
        thumbprint_sha1: config.thumbprint_sha1 || '',
        has_certificate: Boolean(config.cert_pem && config.private_key_pem),
        auto_sync_enabled: Boolean(config.auto_sync_enabled),
        interval_minutes: Number(config.interval_minutes || 15),
        last_sync_at: config.last_sync_at || null,
        last_sync_status: config.last_sync_status || 'PENDIENTE',
        last_sync_summary: config.last_sync_summary || ''
      },
      historial
    });
  } catch (err) {
    console.error('[M365 SYNC STATUS ERROR]:', err);
    res.status(500).json({ error: 'Error consultando estado de sincronización Microsoft 365.' });
  }
});

app.get('/api/m365-sync/certificado', requireAuth, requireSystemAdmin, async (req, res) => {
  try {
    const config = await getSyncConfig();
    if (!config.cert_pem) {
      return res.status(404).json({ error: 'Certificado X.509 no disponible.' });
    }
    res.setHeader('Content-Disposition', 'attachment; filename="CMDS_M365_Graph_Certificado.cer"');
    res.setHeader('Content-Type', 'application/x-x509-ca-cert');
    res.send(config.cert_pem);
  } catch (err) {
    res.status(500).json({ error: 'Error descargando el certificado X.509.' });
  }
});

app.post('/api/m365-sync/config', requireAuth, requireSystemAdmin, async (req, res) => {
  try {
    const { tenant_id, client_id, auto_sync_enabled, interval_minutes } = req.body;
    const saved = await saveSyncConfig({
      tenant_id,
      client_id,
      auto_sync_enabled,
      interval_minutes
    });
    res.json({
      status: 'ok',
      message: 'Configuración de sincronización Microsoft 365 guardada exitosamente.',
      config: {
        tenant_id: saved.tenant_id,
        client_id: saved.client_id,
        thumbprint_sha1: saved.thumbprint_sha1,
        has_certificate: Boolean(saved.cert_pem && saved.private_key_pem),
        auto_sync_enabled: saved.auto_sync_enabled,
        interval_minutes: saved.interval_minutes
      }
    });
  } catch (err) {
    console.error('[M365 SYNC CONFIG ERROR]:', err);
    res.status(500).json({ error: 'Error guardando configuración de sincronización.' });
  }
});

app.post('/api/m365-sync/test', requireAuth, requireWriteAccess, async (req, res) => {
  try {
    const result = await testGraphConnection();
    res.json({
      status: 'ok',
      ...result
    });
  } catch (err) {
    res.status(400).json({
      status: 'error',
      error: err.message || 'No fue posible conectar con Microsoft Graph.'
    });
  }
});

app.post('/api/m365-sync/run', requireAuth, requireWriteAccess, async (req, res) => {
  try {
    const result = await runMicrosoft365Sync({
      trigger: 'MANUAL_UI',
      operatorUsername: req.user.username
    });
    res.json(result);
  } catch (err) {
    console.error('[M365 SYNC RUN ERROR]:', err);
    res.status(400).json({
      status: 'error',
      error: err.message || 'Error ejecutando la sincronización con Microsoft 365.'
    });
  }
});

// ============================================================================
// MÓDULO DE SOLICITUDES DE CREACIÓN DE CUENTAS SALUD (@cmds-salud.cl)
// Flujo: Director Establecimiento -> Dirección de Salud (Aprobación) -> TI (CSV M365)
// ============================================================================
function stripAccentsSalud(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ñ/gi, 'n')
    .replace(/[^a-zA-Z0-9\s._-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeSaludUpper(str) {
  return String(str || '')
    .replace(/[\u00A0\s]+/g, ' ')
    .trim()
    .toLocaleUpperCase('es-CL');
}

const SALUD_ACRONYMS = new Set([
  'TENS', 'TONS', 'SIGGES', 'SOME', 'SAPU', 'SAR', 'OIRS', 'CESFAM', 'CECOSF',
  'PNAC', 'APS', 'GES', 'TI', 'RRHH', 'UAPO', 'CCR', 'COSAM', 'CHCC', 'II'
]);
const SALUD_LOWER = new Set(['de', 'del', 'la', 'las', 'el', 'los', 'y', 'e', 'en', 'a', 'con', 'para', 'por']);

function normalizeSaludTitle(str) {
  const s = String(str || '').replace(/[\u00A0\s]+/g, ' ').trim();
  if (!s) return '';
  return s
    .split(' ')
    .map((tok, idx) => {
      if (tok === '-' || tok === '/') return tok;
      const up = tok.toLocaleUpperCase('es-CL');
      if (SALUD_ACRONYMS.has(up)) return up;
      const low = tok.toLocaleLowerCase('es-CL');
      if (idx > 0 && SALUD_LOWER.has(low)) return low;
      return low.charAt(0).toLocaleUpperCase('es-CL') + low.slice(1);
    })
    .join(' ');
}

function normalizeLicenciaSalud(raw) {
  const s = String(raw || '').trim().toUpperCase();
  if (s.includes('BASIC') || s.includes('BUSINESS')) return 'M365_BUSINESS_BASIC';
  if (s === 'E1' || s === 'A1' || s.includes('O365_E1') || s.includes('E1')) return 'O365_E1';
  return 'O365_E3';
}

function generarCorreoSaludSinColision(nombres, apellidos, existingSet) {
  const nomParts = stripAccentsSalud(nombres).toLowerCase().split(' ').filter(Boolean);
  const apeParts = stripAccentsSalud(apellidos).toLowerCase().split(' ').filter(Boolean);
  const pNom = nomParts[0] || 'usuario';
  const pApe = apeParts[0] || 'salud';
  const sApeIni = apeParts[1] ? apeParts[1].charAt(0) : '';

  const base1 = `${pNom}.${pApe}@cmds-salud.cl`;
  if (!existingSet.has(base1)) {
    existingSet.add(base1);
    return base1;
  }
  if (sApeIni) {
    const base2 = `${pNom}.${pApe}${sApeIni}@cmds-salud.cl`;
    if (!existingSet.has(base2)) {
      existingSet.add(base2);
      return base2;
    }
  }
  let n = 2;
  while (existingSet.has(`${pNom}.${pApe}${n}@cmds-salud.cl`)) {
    n++;
  }
  const finalMail = `${pNom}.${pApe}${n}@cmds-salud.cl`;
  existingSet.add(finalMail);
  return finalMail;
}

function canApproveSolicitudSalud(user) {
  if (!user) return false;
  if (user.rol_acceso === 'ADMIN_SISTEMA' || user.rol_acceso === 'APROBADOR_SALUD') return true;
  return user.rol_acceso === 'GESTOR' && (user.ambito === 'SALUD' || user.ambito === 'GLOBAL');
}

function canCreateSolicitudSalud(user) {
  if (!user) return false;
  if (user.rol_acceso === 'SOLICITANTE_SALUD') return true;
  return canApproveSolicitudSalud(user);
}

function csvEscapeField(val) {
  const s = String(val ?? '').replace(/\r?\n/g, ' ').trim();
  if (s.includes(',') || s.includes('"') || s.includes(';')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function parseEmailList(raw) {
  return String(raw || '')
    .split(/[;,\s]+/)
    .map(s => s.trim().toLowerCase())
    .filter(s => s.includes('@'));
}

async function getNotifSaludConfig() {
  const pool = getPool();
  if (isPgAvailable() && pool) {
    try {
      const r = await pool.query('SELECT * FROM config_notificaciones_salud WHERE id = 1');
      if (r.rowCount > 0) return r.rows[0];
    } catch {}
  } else {
    const store = readLocalStore();
    if (store.config_notificaciones_salud) return store.config_notificaciones_salud;
  }
  return {
    id: 1,
    correos_aprobadores_salud: '',
    correos_ti: 'rhormazabal@cmds.cl, informatica@cmds.cl',
    correos_cc_credenciales: '',
    notificar_nueva_solicitud: true,
    notificar_resolucion_salud: true
  };
}

app.get('/api/solicitudes-salud/notificaciones-config', requireAuth, async (req, res) => {
  try {
    if (req.user.rol_acceso !== 'ADMIN_SISTEMA' && !canApproveSolicitudSalud(req.user)) {
      return res.status(403).json({ error: 'No autorizado.' });
    }
    const config = await getNotifSaludConfig();
    res.json({ config });
  } catch (err) {
    res.status(500).json({ error: 'Error cargando configuración de notificaciones.' });
  }
});

function requirePostgresForWrite(req, res, next) {
  if (!isPgAvailable() || !getPool()) {
    return res.status(503).json({
      error:
        'La base de datos central PostgreSQL no está conectada en este momento (modo Local Sync). Por seguridad no se permite guardar cambios hasta que se restablezca la conexión.'
    });
  }
  return next();
}

app.put('/api/solicitudes-salud/notificaciones-config', requireAuth, requireSystemAdmin, requirePostgresForWrite, async (req, res) => {
  try {
    const {
      correos_aprobadores_salud = '',
      correos_ti = '',
      correos_cc_credenciales = '',
      notificar_nueva_solicitud = true,
      notificar_resolucion_salud = true
    } = req.body;
    const cleanAprob = parseEmailList(correos_aprobadores_salud).join(', ');
    const cleanTi = parseEmailList(correos_ti).join(', ');
    const cleanCcCred = parseEmailList(correos_cc_credenciales).join(', ');
    const nowIso = new Date().toISOString();
    const pool = getPool();

    if (isPgAvailable() && pool) {
      await pool.query(
        `INSERT INTO config_notificaciones_salud
         (id, correos_aprobadores_salud, correos_ti, correos_cc_credenciales, notificar_nueva_solicitud, notificar_resolucion_salud, updated_at)
         VALUES (1, $1, $2, $3, $4, $5, $6)
         ON CONFLICT (id) DO UPDATE SET
           correos_aprobadores_salud = EXCLUDED.correos_aprobadores_salud,
           correos_ti = EXCLUDED.correos_ti,
           correos_cc_credenciales = EXCLUDED.correos_cc_credenciales,
           notificar_nueva_solicitud = EXCLUDED.notificar_nueva_solicitud,
           notificar_resolucion_salud = EXCLUDED.notificar_resolucion_salud,
           updated_at = EXCLUDED.updated_at`,
        [cleanAprob, cleanTi, cleanCcCred, Boolean(notificar_nueva_solicitud), Boolean(notificar_resolucion_salud), nowIso]
      );
    } else {
      const store = readLocalStore();
      store.config_notificaciones_salud = {
        id: 1,
        correos_aprobadores_salud: cleanAprob,
        correos_ti: cleanTi,
        correos_cc_credenciales: cleanCcCred,
        notificar_nueva_solicitud: Boolean(notificar_nueva_solicitud),
        notificar_resolucion_salud: Boolean(notificar_resolucion_salud),
        updated_at: nowIso
      };
      writeLocalStore(store);
    }

    res.json({
      status: 'ok',
      config: {
        correos_aprobadores_salud: cleanAprob,
        correos_ti: cleanTi,
        correos_cc_credenciales: cleanCcCred,
        notificar_nueva_solicitud: Boolean(notificar_nueva_solicitud),
        notificar_resolucion_salud: Boolean(notificar_resolucion_salud)
      },
      message: 'Configuración de notificaciones por correo guardada correctamente.'
    });
  } catch (err) {
    console.error('[PUT NOTIF SALUD CONFIG ERROR]:', err);
    res.status(500).json({ error: 'Error guardando configuración de notificaciones.' });
  }
});

app.get('/api/solicitudes-salud/establecimiento-usuarios', requireAuth, async (req, res) => {
  try {
    const state = await getFullState();
    const dbCurrentUser = (state.usuarios_sistema || []).find(u => Number(u.id) === Number(req.user.id));
    const userEstId = dbCurrentUser?.establecimiento_id || req.user.establecimiento_id || null;
    const requestedEstId = req.query.establecimiento_id ? Number(req.query.establecimiento_id) : null;
    const estId = req.user.rol_acceso === 'SOLICITANTE_SALUD' ? Number(userEstId || 0) : Number(requestedEstId || userEstId || 0);

    if (!estId) {
      return res.status(400).json({ error: 'No se encontró un establecimiento de Salud asignado.' });
    }
    const estObj = (state.establecimientos || []).find(e => Number(e.id) === estId);
    if (!estObj) {
      return res.status(404).json({ error: 'Establecimiento no encontrado.' });
    }

    const cupoByIdMap = new Map((state.cupos_licencia || []).map(c => [c.id, c]));
    const tipoByIdMap = new Map((state.tipos_licencia || []).map(t => [t.id, t]));
    const activeAsigsByUser = new Map();
    for (const a of state.asignaciones_licencia || []) {
      if (a.estado !== 'ACTIVA') continue;
      if (!activeAsigsByUser.has(a.usuario_id)) activeAsigsByUser.set(a.usuario_id, []);
      activeAsigsByUser.get(a.usuario_id).push(a);
    }

    const filtro = String(req.query.filtro || 'TODAS').toUpperCase();
    const usuarios = (state.usuarios_m365 || [])
      .filter(u => Number(u.establecimiento_id) === estId)
      .map(u => {
        const asigs = activeAsigsByUser.get(u.id) || [];
        const licNames = [];
        let hasE3 = false;
        let hasE1Basic = false;
        for (const a of asigs) {
          const cupo = cupoByIdMap.get(a.cupo_licencia_id);
          const tipo = cupo ? tipoByIdMap.get(cupo.tipo_licencia_id) : null;
          if (!tipo) continue;
          licNames.push(tipo.nombre);
          if (tipo.codigo_sku === 'O365_E3') hasE3 = true;
          if (tipo.codigo_sku === 'O365_E1' || tipo.codigo_sku === 'M365_BUS_BASIC' || tipo.codigo_sku === 'M365_BUSINESS_BASIC') {
            hasE1Basic = true;
          }
        }
        const categoria_licencia = hasE3 ? 'E3' : hasE1Basic ? 'E1_BASIC' : 'SIN_LICENCIA';
        return {
          id: u.id,
          nombre_completo: u.nombre_completo,
          email: u.email,
          cargo: u.cargo || '',
          estado_cuenta: u.estado_cuenta,
          cuenta_bloqueada: Boolean(u.cuenta_bloqueada),
          licencias: licNames.join(' + ') || 'Sin licencia activa',
          categoria_licencia
        };
      })
      .filter(u => {
        if (filtro === 'E3') return u.categoria_licencia === 'E3';
        if (filtro === 'E1_BASIC') return u.categoria_licencia === 'E1_BASIC';
        if (filtro === 'SIN_LICENCIA') return u.categoria_licencia === 'SIN_LICENCIA' && u.estado_cuenta === 'ACTIVO';
        if (filtro === 'ACTIVOS') return u.estado_cuenta === 'ACTIVO';
        return true;
      })
      .sort((a, b) => String(a.nombre_completo || '').localeCompare(String(b.nombre_completo || ''), 'es'));

    res.json({
      establecimiento: estObj,
      total: usuarios.length,
      usuarios
    });
  } catch (err) {
    console.error('[GET ESTABLECIMIENTO USUARIOS ERROR]:', err);
    res.status(500).json({ error: 'Error cargando funcionarios del establecimiento.' });
  }
});

app.get('/api/solicitudes-salud/establecimiento-usuarios/export-excel', requireAuth, async (req, res) => {
  try {
    const state = await getFullState();
    const dbCurrentUser = (state.usuarios_sistema || []).find(u => Number(u.id) === Number(req.user.id));
    const userEstId = dbCurrentUser?.establecimiento_id || req.user.establecimiento_id || null;
    const requestedEstId = req.query.establecimiento_id ? Number(req.query.establecimiento_id) : null;
    const estId = req.user.rol_acceso === 'SOLICITANTE_SALUD' ? Number(userEstId || 0) : Number(requestedEstId || userEstId || 0);
    if (!estId) return res.status(400).json({ error: 'Establecimiento no asignado.' });
    const estObj = (state.establecimientos || []).find(e => Number(e.id) === estId);
    if (!estObj) return res.status(404).json({ error: 'Establecimiento no encontrado.' });

    const cupoByIdMap = new Map((state.cupos_licencia || []).map(c => [c.id, c]));
    const tipoByIdMap = new Map((state.tipos_licencia || []).map(t => [t.id, t]));
    const activeAsigsByUser = new Map();
    for (const a of state.asignaciones_licencia || []) {
      if (a.estado !== 'ACTIVA') continue;
      if (!activeAsigsByUser.has(a.usuario_id)) activeAsigsByUser.set(a.usuario_id, []);
      activeAsigsByUser.get(a.usuario_id).push(a);
    }

    const filtro = String(req.query.filtro || 'TODAS').toUpperCase();
    const rows = (state.usuarios_m365 || [])
      .filter(u => Number(u.establecimiento_id) === estId)
      .map(u => {
        const asigs = activeAsigsByUser.get(u.id) || [];
        const licNames = [];
        let hasE3 = false;
        let hasE1Basic = false;
        for (const a of asigs) {
          const cupo = cupoByIdMap.get(a.cupo_licencia_id);
          const tipo = cupo ? tipoByIdMap.get(cupo.tipo_licencia_id) : null;
          if (!tipo) continue;
          licNames.push(tipo.nombre);
          if (tipo.codigo_sku === 'O365_E3') hasE3 = true;
          if (tipo.codigo_sku === 'O365_E1' || tipo.codigo_sku === 'M365_BUS_BASIC' || tipo.codigo_sku === 'M365_BUSINESS_BASIC') {
            hasE1Basic = true;
          }
        }
        const categoria_licencia = hasE3 ? 'E3' : hasE1Basic ? 'E1_BASIC' : 'SIN_LICENCIA';
        return { u, licNames, categoria_licencia };
      })
      .filter(({ u, categoria_licencia }) => {
        if (filtro === 'E3') return categoria_licencia === 'E3';
        if (filtro === 'E1_BASIC') return categoria_licencia === 'E1_BASIC';
        if (filtro === 'SIN_LICENCIA') return categoria_licencia === 'SIN_LICENCIA' && u.estado_cuenta === 'ACTIVO';
        if (filtro === 'ACTIVOS') return u.estado_cuenta === 'ACTIVO';
        return true;
      })
      .sort((a, b) => String(a.u.nombre_completo || '').localeCompare(String(b.u.nombre_completo || ''), 'es'))
      .map(({ u, licNames }) => ({
        Establecimiento: estObj.nombre,
        Nombre_Completo: u.nombre_completo,
        Correo_M365: u.email,
        Cargo: u.cargo || '',
        Licencia_Activa: licNames.join(' + ') || 'Sin licencia activa',
        Estado: u.cuenta_bloqueada ? 'BLOQUEADA' : u.estado_cuenta
      }));

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [{ wch: 28 }, { wch: 32 }, { wch: 34 }, { wch: 28 }, { wch: 32 }, { wch: 14 }];
    XLSX.utils.book_append_sheet(wb, ws, 'FUNCIONARIOS_CESFAM');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const safeName = String(estObj.nombre || 'CESFAM').replace(/[^a-zA-Z0-9_-]/g, '_');
    res.setHeader('Content-Disposition', `attachment; filename="Nomina_${safeName}_${filtro}.xlsx"`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(buf);
  } catch (err) {
    console.error('[EXPORT ESTABLECIMIENTO USUARIOS ERROR]:', err);
    res.status(500).json({ error: 'Error exportando nómina del establecimiento.' });
  }
});

app.put('/api/solicitudes-salud/establecimiento-usuarios/:userId/cargo', requireAuth, requirePostgresForWrite, async (req, res) => {
  try {
    const userId = Number(req.params.userId);
    const cargoNuevo = normalizeSaludTitle(req.body.cargo || '');
    if (!cargoNuevo) {
      return res.status(400).json({ error: 'Debe ingresar un cargo válido.' });
    }

    const state = await getFullState();
    const target = (state.usuarios_m365 || []).find(u => Number(u.id) === userId);
    if (!target) {
      return res.status(404).json({ error: 'Funcionario no encontrado.' });
    }

    // Seguridad estricta: un Director solo puede actualizar cargos de su propio establecimiento
    if (req.user.rol_acceso === 'SOLICITANTE_SALUD') {
      const dbCurrentUser = (state.usuarios_sistema || []).find(u => Number(u.id) === Number(req.user.id));
      const userEstId = Number(dbCurrentUser?.establecimiento_id || req.user.establecimiento_id || 0);
      if (!userEstId || Number(target.establecimiento_id) !== userEstId) {
        return res.status(403).json({ error: 'Solo puede actualizar cargos de funcionarios pertenecientes a su establecimiento.' });
      }
    } else if (!canApproveSolicitudSalud(req.user)) {
      return res.status(403).json({ error: 'No tiene permisos para actualizar cargos.' });
    }

    const nowIso = new Date().toISOString();
    const pool = getPool();
    if (isPgAvailable() && pool) {
      await pool.query('UPDATE usuarios_m365 SET cargo = $1, updated_at = $2 WHERE id = $3', [cargoNuevo, nowIso, userId]);
    } else {
      const store = readLocalStore();
      const row = (store.usuarios_m365 || []).find(u => Number(u.id) === userId);
      if (row) {
        row.cargo = cargoNuevo;
        row.updated_at = nowIso;
        writeLocalStore(store);
      }
    }
    invalidateStateCache();

    const ip = String(req.headers['x-forwarded-for'] || req.ip || req.socket.remoteAddress || '127.0.0.1').split(',')[0].trim();
    await registrarAuditoria(
      req.user.username,
      'ACTUALIZAR_CARGO_ESTABLECIMIENTO',
      ip,
      true,
      `Cargo actualizado para ${target.email}: '${target.cargo || ''}' -> '${cargoNuevo}'`
    );

    res.json({
      status: 'ok',
      cargo: cargoNuevo,
      message: `Cargo de ${target.nombre_completo} actualizado a "${cargoNuevo}".`
    });
  } catch (err) {
    console.error('[PUT CARGO ESTABLECIMIENTO ERROR]:', err);
    res.status(500).json({ error: 'Error al actualizar el cargo del funcionario.' });
  }
});

// Buscador de funcionarios Salud para Liberación de Licencias y Traslados entre Establecimientos
app.get('/api/solicitudes-salud/buscar-funcionarios', requireAuth, async (req, res) => {
  try {
    const state = await getFullState();
    const domSalud = (state.dominios || []).find(d => String(d.dominio || '').toLowerCase() === 'cmds-salud.cl');
    const estById = new Map((state.establecimientos || []).map(e => [Number(e.id), e]));
    const cupoById = new Map((state.cupos_licencia || []).map(c => [c.id, c]));
    const tipoById = new Map((state.tipos_licencia || []).map(t => [t.id, t]));
    const activeAsigsByUser = new Map();
    for (const a of state.asignaciones_licencia || []) {
      if (a.estado !== 'ACTIVA') continue;
      if (!activeAsigsByUser.has(a.usuario_id)) activeAsigsByUser.set(a.usuario_id, []);
      activeAsigsByUser.get(a.usuario_id).push(a);
    }

    const dbCurrentUser = (state.usuarios_sistema || []).find(u => Number(u.id) === Number(req.user.id));
    const userEstId = Number(dbCurrentUser?.establecimiento_id || req.user.establecimiento_id || 0);
    const modo = String(req.query.modo || 'PROPIO').toUpperCase(); // PROPIO | OTROS | TODOS
    const q = String(req.query.q || '').trim().toLowerCase();

    const lista = (state.usuarios_m365 || [])
      .filter(u => {
        if (domSalud && Number(u.dominio_id) !== Number(domSalud.id)) return false;
        if (u.estado_cuenta !== 'ACTIVO' || u.cuenta_bloqueada) return false;
        if (modo === 'PROPIO' && userEstId) {
          if (Number(u.establecimiento_id) !== userEstId) return false;
        } else if (modo === 'OTROS' && userEstId) {
          if (Number(u.establecimiento_id) === userEstId) return false;
        }
        if (q) {
          const est = estById.get(Number(u.establecimiento_id));
          const m =
            String(u.nombre_completo || '').toLowerCase().includes(q) ||
            String(u.email || '').toLowerCase().includes(q) ||
            String(u.cargo || '').toLowerCase().includes(q) ||
            String(est?.nombre || '').toLowerCase().includes(q);
          if (!m) return false;
        }
        return true;
      })
      .slice(0, 60)
      .map(u => {
        const est = estById.get(Number(u.establecimiento_id));
        const asigs = activeAsigsByUser.get(u.id) || [];
        const licNames = asigs
          .map(a => {
            const c = cupoById.get(a.cupo_licencia_id);
            const t = c ? tipoById.get(c.tipo_licencia_id) : null;
            return t ? t.nombre : '';
          })
          .filter(Boolean);
        return {
          id: u.id,
          m365_object_id: u.m365_object_id || '',
          nombre_completo: u.nombre_completo,
          email: u.email,
          cargo: u.cargo || '',
          establecimiento_id: u.establecimiento_id || null,
          establecimiento_nombre: est ? est.nombre : 'Sin Establecimiento',
          licencia_actual: licNames.join(' + ') || 'Sin licencia activa',
          tiene_licencia: licNames.length > 0
        };
      });

    res.json({ funcionarios: lista });
  } catch (err) {
    console.error('[BUSCAR FUNCIONARIOS SALUD ERROR]:', err);
    res.status(500).json({ error: 'Error buscando funcionarios de Salud.' });
  }
});

// Repositorio de Cuentas Liberadas (Retención Obligatoria 5 Años)
app.get('/api/solicitudes-salud/repositorio-liberadas', requireAuth, async (req, res) => {
  try {
    const state = await getFullState();
    const dbCurrentUser = (state.usuarios_sistema || []).find(u => Number(u.id) === Number(req.user.id));
    const userEstId = Number(dbCurrentUser?.establecimiento_id || req.user.establecimiento_id || 0);
    const pool = getPool();
    let rows = [];
    if (isPgAvailable() && pool) {
      const r = await pool.query('SELECT * FROM repositorio_cuentas_liberadas ORDER BY fecha_liberacion DESC, id DESC');
      rows = r.rows;
    }
    if (req.user.rol_acceso === 'SOLICITANTE_SALUD' && userEstId) {
      rows = rows.filter(r => Number(r.establecimiento_id) === userEstId);
    }
    res.json({ total: rows.length, registros: rows });
  } catch (err) {
    console.error('[GET REPOSITORIO LIBERADAS ERROR]:', err);
    res.status(500).json({ error: 'Error cargando el repositorio de cuentas liberadas.' });
  }
});

app.get('/api/solicitudes-salud/repositorio-liberadas/export-excel', requireAuth, async (req, res) => {
  try {
    const state = await getFullState();
    const dbCurrentUser = (state.usuarios_sistema || []).find(u => Number(u.id) === Number(req.user.id));
    const userEstId = Number(dbCurrentUser?.establecimiento_id || req.user.establecimiento_id || 0);
    const pool = getPool();
    let rows = [];
    if (isPgAvailable() && pool) {
      const r = await pool.query('SELECT * FROM repositorio_cuentas_liberadas ORDER BY fecha_liberacion DESC, id DESC');
      rows = r.rows;
    }
    if (req.user.rol_acceso === 'SOLICITANTE_SALUD' && userEstId) {
      rows = rows.filter(r => Number(r.establecimiento_id) === userEstId);
    }
    const data = rows.map(r => ({
      Codigo_Solicitud: r.codigo_solicitud || '',
      Establecimiento: r.establecimiento_nombre || '',
      Nombre_Completo: r.nombre_completo || '',
      Correo_M365: r.email || '',
      Cargo: r.cargo || '',
      Licencia_Liberada: r.licencia_liberada || '',
      Motivo_Liberacion: r.motivo_liberacion || '',
      Buzon_Compartido: r.convertido_buzon_compartido ? 'SI' : 'NO',
      Fecha_Liberacion: r.fecha_liberacion ? new Date(r.fecha_liberacion).toLocaleDateString('es-CL') : '',
      Solicitado_Por: r.solicitante_nombre || '',
      Aprobado_Por: r.aprobador_nombre || '',
      Ejecutado_Por_TI: r.ejecutor_ti_nombre || '',
      Observacion_TI: r.observacion_ti || ''
    }));
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(data);
    ws['!cols'] = [
      { wch: 20 }, { wch: 28 }, { wch: 30 }, { wch: 30 }, { wch: 22 }, { wch: 24 },
      { wch: 28 }, { wch: 18 }, { wch: 16 }, { wch: 24 }, { wch: 24 }, { wch: 24 }, { wch: 32 }
    ];
    XLSX.utils.book_append_sheet(wb, ws, 'REPOSITORIO_LIBERADAS');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Disposition', 'attachment; filename="Repositorio_Cuentas_Liberadas_Salud_CMDS.xlsx"');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(buf);
  } catch (err) {
    console.error('[EXPORT REPOSITORIO LIBERADAS ERROR]:', err);
    res.status(500).json({ error: 'Error exportando repositorio de cuentas liberadas.' });
  }
});

// Crear Solicitud de LIBERACIÓN DE LICENCIA (Desactivación con retención de 5 años)
app.post('/api/solicitudes-salud/liberacion', requireAuth, requirePostgresForWrite, async (req, res) => {
  try {
    if (!canCreateSolicitudSalud(req.user)) {
      return res.status(403).json({ error: 'No tiene permisos para solicitar liberaciones de licencia.' });
    }
    const { establecimiento_id, observacion_solicitante, items } = req.body;
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'Debe seleccionar al menos un funcionario para liberar su licencia.' });
    }

    const state = await getFullState();
    const dbCurrentUser = (state.usuarios_sistema || []).find(u => Number(u.id) === Number(req.user.id));
    const lockedEstId = Number(dbCurrentUser?.establecimiento_id || req.user.establecimiento_id || 0);
    const estId = req.user.rol_acceso === 'SOLICITANTE_SALUD' ? lockedEstId : Number(establecimiento_id || lockedEstId || 0);
    const estObj = (state.establecimientos || []).find(e => Number(e.id) === estId && e.sector === 'SALUD');
    if (!estObj) {
      return res.status(400).json({ error: 'Establecimiento de Salud inválido.' });
    }

    const userById = new Map((state.usuarios_m365 || []).map(u => [Number(u.id), u]));
    const cupoById = new Map((state.cupos_licencia || []).map(c => [c.id, c]));
    const tipoById = new Map((state.tipos_licencia || []).map(t => [t.id, t]));
    const activeAsigsByUser = new Map();
    for (const a of state.asignaciones_licencia || []) {
      if (a.estado !== 'ACTIVA') continue;
      if (!activeAsigsByUser.has(a.usuario_id)) activeAsigsByUser.set(a.usuario_id, []);
      activeAsigsByUser.get(a.usuario_id).push(a);
    }

    const prepared = [];
    for (const it of items) {
      const u = userById.get(Number(it.usuario_m365_id));
      if (!u) continue;
      if (req.user.rol_acceso === 'SOLICITANTE_SALUD' && Number(u.establecimiento_id) !== estObj.id) {
        return res.status(403).json({ error: `El funcionario ${u.nombre_completo} no pertenece a su establecimiento.` });
      }
      const asigs = activeAsigsByUser.get(u.id) || [];
      const licActual = asigs
        .map(a => {
          const c = cupoById.get(a.cupo_licencia_id);
          const t = c ? tipoById.get(c.tipo_licencia_id) : null;
          return t ? t.nombre : '';
        })
        .filter(Boolean)
        .join(' + ') || 'Sin licencia activa';

      prepared.push({
        usuario_m365_id: u.id,
        m365_object_id: u.m365_object_id || '',
        nombres: u.nombres || u.nombre_completo,
        apellidos: u.apellidos || '',
        nombre_completo: u.nombre_completo,
        cargo: u.cargo || '',
        correo_sugerido: u.email,
        licencia_actual: licActual,
        motivo_solicitud: String(it.motivo_solicitud || 'Término de funciones / Liberación de licencia').trim(),
        convertir_buzon_compartido: it.convertir_buzon_compartido !== false
      });
    }

    if (!prepared.length) {
      return res.status(400).json({ error: 'No se encontraron funcionarios válidos en la solicitud.' });
    }

    const nowIso = new Date().toISOString();
    const year = new Date().getFullYear();
    const pool = getPool();
    const client = await pool.connect();
    let createdSol = null;
    try {
      await client.query('BEGIN');
      const cntRes = await client.query('SELECT COALESCE(MAX(id), 0)::int + 1 AS next_num FROM solicitudes_cuentas_salud');
      const codigo = `SOL-LIB-${year}-${String(cntRes.rows[0].next_num).padStart(4, '0')}`;
      const solIns = await client.query(
        `INSERT INTO solicitudes_cuentas_salud
         (codigo_solicitud, tipo_solicitud, establecimiento_id, establecimiento_nombre, solicitante_id, solicitante_username, solicitante_nombre, solicitante_email, estado, observacion_solicitante, created_at, updated_at)
         VALUES ($1, 'LIBERACION', $2, $3, $4, $5, $6, $7, 'PENDIENTE_APROBACION', $8, $9, $9)
         RETURNING *`,
        [codigo, estObj.id, estObj.nombre, req.user.id, req.user.username, req.user.nombre_completo, req.user.email || '', String(observacion_solicitante || '').trim(), nowIso]
      );
      createdSol = solIns.rows[0];

      for (const p of prepared) {
        await client.query(
          `INSERT INTO solicitudes_cuentas_items
           (solicitud_id, nombres, apellidos, nombre_completo, cargo, departamento, correo_sugerido, licencia_solicitada, licencia_aprobada, estado_item, observacion, usuario_m365_id, m365_object_id, licencia_actual, establecimiento_origen_id, establecimiento_origen_nombre, motivo_solicitud, convertir_buzon_compartido, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'LIBERACION','','PENDIENTE',$8,$9,$10,$11,$12,$13,$8,$14,$15,$15)`,
          [
            createdSol.id, p.nombres, p.apellidos, p.nombre_completo, p.cargo, estObj.nombre, p.correo_sugerido,
            p.motivo_solicitud, p.usuario_m365_id, p.m365_object_id, p.licencia_actual, estObj.id, estObj.nombre,
            p.convertir_buzon_compartido, nowIso
          ]
        );
      }
      await client.query('COMMIT');
    } catch (txErr) {
      await client.query('ROLLBACK');
      throw txErr;
    } finally {
      client.release();
    }

    const ip = String(req.headers['x-forwarded-for'] || req.ip || req.socket.remoteAddress || '127.0.0.1').split(',')[0].trim();
    await registrarAuditoria(req.user.username, 'CREAR_SOLICITUD_LIBERACION_SALUD', ip, true, `Solicitud ${createdSol.codigo_solicitud} (${estObj.nombre}) con ${prepared.length} cuenta(s)`);

    // Notificar a Dirección de Salud
    getNotifSaludConfig()
      .then(cfg => {
        const dest = parseEmailList(cfg.correos_aprobadores_salud);
        if (!cfg.notificar_nueva_solicitud || dest.length === 0) return;
        return sendGraphMailWithAttachment({
          toEmails: dest,
          subject: `[CMDS Salud — Liberación de Licencia] Nueva Solicitud ${createdSol.codigo_solicitud} (${estObj.nombre})`,
          htmlBody: `<div style="font-family:Segoe UI,Arial,sans-serif;color:#1e293b;max-width:660px;line-height:1.5;">
            <div style="background:#b45309;color:#fff;padding:16px 20px;border-radius:10px 10px 0 0;">
              <h2 style="margin:0;font-size:17px;">Nueva Solicitud de Liberación de Licencia</h2>
              <p style="margin:4px 0 0;font-size:12px;opacity:.9;">${createdSol.codigo_solicitud} — ${estObj.nombre}</p>
            </div>
            <div style="border:1px solid #e2e8f0;border-top:none;padding:18px 20px;border-radius:0 0 10px 10px;">
              <p>Se ha ingresado una solicitud de <strong>desactivación de cuenta y liberación de licencia</strong>:</p>
              <ul style="background:#f8fafc;padding:12px 24px;border-radius:8px;border:1px solid #e2e8f0;font-size:13px;">
                <li><strong>Establecimiento:</strong> ${estObj.nombre}</li>
                <li><strong>Solicitado por:</strong> ${req.user.nombre_completo} (${req.user.username})</li>
                <li><strong>Cuentas a liberar:</strong> ${prepared.length}</li>
              </ul>
              <p style="font-size:13px;">Ingrese a <strong>Solicitudes Cuentas Salud</strong> para aprobar o rechazar esta solicitud.</p>
            </div></div>`
        });
      })
      .catch(e => console.warn('[NOTIF LIBERACION ERROR]:', e.message));

    res.status(201).json({
      status: 'ok',
      solicitud: createdSol,
      message: `Solicitud de liberación ${createdSol.codigo_solicitud} enviada a Dirección de Salud (${prepared.length} cuenta(s)).`
    });
  } catch (err) {
    console.error('[POST LIBERACION SALUD ERROR]:', err);
    res.status(500).json({ error: 'Error creando la solicitud de liberación de licencia.' });
  }
});

// Crear Solicitud de TRASLADO DE ESTABLECIMIENTO (Salida / Recepción / Directo TI)
app.post('/api/solicitudes-salud/traslado', requireAuth, requirePostgresForWrite, async (req, res) => {
  try {
    if (!canCreateSolicitudSalud(req.user)) {
      return res.status(403).json({ error: 'No tiene permisos para solicitar traslados de establecimiento.' });
    }
    const { observacion_solicitante, ejecucion_directa, items } = req.body;
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'Debe seleccionar al menos un funcionario para trasladar.' });
    }

    const esDirectoTi = Boolean(ejecucion_directa) && req.user.rol_acceso === 'ADMIN_SISTEMA';
    const state = await getFullState();
    const estById = new Map((state.establecimientos || []).map(e => [Number(e.id), e]));
    const userById = new Map((state.usuarios_m365 || []).map(u => [Number(u.id), u]));
    const cupoById = new Map((state.cupos_licencia || []).map(c => [c.id, c]));
    const tipoById = new Map((state.tipos_licencia || []).map(t => [t.id, t]));
    const activeAsigsByUser = new Map();
    for (const a of state.asignaciones_licencia || []) {
      if (a.estado !== 'ACTIVA') continue;
      if (!activeAsigsByUser.has(a.usuario_id)) activeAsigsByUser.set(a.usuario_id, []);
      activeAsigsByUser.get(a.usuario_id).push(a);
    }

    const dbCurrentUser = (state.usuarios_sistema || []).find(u => Number(u.id) === Number(req.user.id));
    const userEstId = Number(dbCurrentUser?.establecimiento_id || req.user.establecimiento_id || 0);
    const userEstObj = userEstId ? estById.get(userEstId) : null;

    const prepared = [];
    for (const it of items) {
      const u = userById.get(Number(it.usuario_m365_id));
      if (!u) continue;
      const estOrigen = estById.get(Number(u.establecimiento_id));
      const estDestino = estById.get(Number(it.establecimiento_destino_id));
      if (!estDestino || estDestino.sector !== 'SALUD') {
        return res.status(400).json({ error: `Debe seleccionar un establecimiento de Salud de destino válido para ${u.nombre_completo}.` });
      }
      if (Number(u.establecimiento_id) === Number(estDestino.id)) {
        return res.status(400).json({ error: `${u.nombre_completo} ya pertenece a ${estDestino.nombre}.` });
      }
      if (req.user.rol_acceso === 'SOLICITANTE_SALUD' && userEstId) {
        const esSalida = Number(u.establecimiento_id) === userEstId;
        const esRecepcion = Number(estDestino.id) === userEstId;
        if (!esSalida && !esRecepcion) {
          return res.status(403).json({ error: 'Un Director solo puede solicitar traslados que salgan desde o lleguen hacia su propio establecimiento.' });
        }
      }
      const asigs = activeAsigsByUser.get(u.id) || [];
      const licActual = asigs
        .map(a => {
          const c = cupoById.get(a.cupo_licencia_id);
          const t = c ? tipoById.get(c.tipo_licencia_id) : null;
          return t ? t.nombre : '';
        })
        .filter(Boolean)
        .join(' + ') || 'Sin licencia activa';

      prepared.push({
        usuario_m365_id: u.id,
        m365_object_id: u.m365_object_id || '',
        nombres: u.nombres || u.nombre_completo,
        apellidos: u.apellidos || '',
        nombre_completo: u.nombre_completo,
        cargo: u.cargo || '',
        correo_sugerido: u.email,
        licencia_actual: licActual,
        establecimiento_origen_id: estOrigen ? estOrigen.id : null,
        establecimiento_origen_nombre: estOrigen ? estOrigen.nombre : 'Sin Establecimiento',
        establecimiento_destino_id: estDestino.id,
        establecimiento_destino_nombre: estDestino.nombre,
        motivo_solicitud: String(it.motivo_solicitud || 'Cambio de establecimiento manteniendo cuenta y licencia').trim()
      });
    }

    if (!prepared.length) {
      return res.status(400).json({ error: 'No se encontraron traslados válidos.' });
    }

    const headEstId = userEstObj ? userEstObj.id : prepared[0].establecimiento_destino_id;
    const headEstNombre = userEstObj ? userEstObj.nombre : `${prepared[0].establecimiento_origen_nombre} → ${prepared[0].establecimiento_destino_nombre}`;
    const nowIso = new Date().toISOString();
    const year = new Date().getFullYear();
    const pool = getPool();
    const client = await pool.connect();
    let createdSol = null;
    try {
      await client.query('BEGIN');
      const cntRes = await client.query('SELECT COALESCE(MAX(id), 0)::int + 1 AS next_num FROM solicitudes_cuentas_salud');
      const codigo = `SOL-TRAS-${year}-${String(cntRes.rows[0].next_num).padStart(4, '0')}`;
      const estadoInicial = esDirectoTi ? 'COMPLETADA' : 'PENDIENTE_APROBACION';

      const solIns = await client.query(
        `INSERT INTO solicitudes_cuentas_salud
         (codigo_solicitud, tipo_solicitud, establecimiento_id, establecimiento_nombre, solicitante_id, solicitante_username, solicitante_nombre, solicitante_email, estado, observacion_solicitante, aprobador_id, aprobador_nombre, fecha_aprobacion, ejecutor_ti_id, ejecutor_ti_nombre, fecha_ejecucion_ti, observacion_ti, created_at, updated_at)
         VALUES ($1, 'TRASLADO', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $17)
         RETURNING *`,
        [
          codigo, headEstId, headEstNombre, req.user.id, req.user.username, req.user.nombre_completo, req.user.email || '',
          estadoInicial, String(observacion_solicitante || '').trim(),
          esDirectoTi ? req.user.id : null, esDirectoTi ? req.user.nombre_completo : '', esDirectoTi ? nowIso : null,
          esDirectoTi ? req.user.id : null, esDirectoTi ? req.user.nombre_completo : '', esDirectoTi ? nowIso : null,
          esDirectoTi ? 'Traslado directo ejecutado por Administración TI' : '',
          nowIso
        ]
      );
      createdSol = solIns.rows[0];

      for (const p of prepared) {
        await client.query(
          `INSERT INTO solicitudes_cuentas_items
           (solicitud_id, nombres, apellidos, nombre_completo, cargo, departamento, correo_sugerido, licencia_solicitada, licencia_aprobada, estado_item, observacion, usuario_m365_id, m365_object_id, licencia_actual, establecimiento_origen_id, establecimiento_origen_nombre, establecimiento_destino_id, establecimiento_destino_nombre, motivo_solicitud, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'TRASLADO','',$8,$9,$10,$11,$12,$13,$14,$15,$16,$9,$17,$17)`,
          [
            createdSol.id, p.nombres, p.apellidos, p.nombre_completo, p.cargo, p.establecimiento_destino_nombre, p.correo_sugerido,
            esDirectoTi ? 'TRASLADADO' : 'PENDIENTE', p.motivo_solicitud, p.usuario_m365_id, p.m365_object_id, p.licencia_actual,
            p.establecimiento_origen_id, p.establecimiento_origen_nombre, p.establecimiento_destino_id, p.establecimiento_destino_nombre, nowIso
          ]
        );
        if (esDirectoTi) {
          await client.query(
            `UPDATE usuarios_m365 SET establecimiento_id = $1, departamento = $2, updated_at = $3 WHERE id = $4`,
            [p.establecimiento_destino_id, normalizeSaludTitle(p.establecimiento_destino_nombre), nowIso, p.usuario_m365_id]
          );
        }
      }
      await client.query('COMMIT');
    } catch (txErr) {
      await client.query('ROLLBACK');
      throw txErr;
    } finally {
      client.release();
    }

    if (esDirectoTi) invalidateStateCache();

    const ip = String(req.headers['x-forwarded-for'] || req.ip || req.socket.remoteAddress || '127.0.0.1').split(',')[0].trim();
    await registrarAuditoria(
      req.user.username,
      esDirectoTi ? 'TRASLADO_DIRECTO_TI_SALUD' : 'CREAR_SOLICITUD_TRASLADO_SALUD',
      ip,
      true,
      `Solicitud ${createdSol.codigo_solicitud} (${prepared.length} funcionario(s))`
    );

    if (!esDirectoTi) {
      getNotifSaludConfig()
        .then(cfg => {
          const dest = parseEmailList(cfg.correos_aprobadores_salud);
          if (!cfg.notificar_nueva_solicitud || dest.length === 0) return;
          return sendGraphMailWithAttachment({
            toEmails: dest,
            subject: `[CMDS Salud — Traslado] Nueva Solicitud ${createdSol.codigo_solicitud} (${headEstNombre})`,
            htmlBody: `<div style="font-family:Segoe UI,Arial,sans-serif;color:#1e293b;max-width:660px;line-height:1.5;">
              <div style="background:#4f46e5;color:#fff;padding:16px 20px;border-radius:10px 10px 0 0;">
                <h2 style="margin:0;font-size:17px;">Nueva Solicitud de Traslado de Establecimiento</h2>
                <p style="margin:4px 0 0;font-size:12px;opacity:.9;">${createdSol.codigo_solicitud} — ${headEstNombre}</p>
              </div>
              <div style="border:1px solid #e2e8f0;border-top:none;padding:18px 20px;border-radius:0 0 10px 10px;">
                <p>Se ha ingresado una solicitud de <strong>traslado de funcionario(s) manteniendo su cuenta y licencia</strong>:</p>
                <ul style="background:#f8fafc;padding:12px 24px;border-radius:8px;border:1px solid #e2e8f0;font-size:13px;">
                  <li><strong>Solicitado por:</strong> ${req.user.nombre_completo} (${req.user.username})</li>
                  <li><strong>Funcionarios a trasladar:</strong> ${prepared.length}</li>
                </ul>
                <p style="font-size:13px;">Ingrese a <strong>Solicitudes Cuentas Salud</strong> para aprobar o rechazar este traslado.</p>
              </div></div>`
          });
        })
        .catch(e => console.warn('[NOTIF TRASLADO ERROR]:', e.message));
    }

    res.status(201).json({
      status: 'ok',
      solicitud: createdSol,
      message: esDirectoTi
        ? `Traslado directo ${createdSol.codigo_solicitud} aplicado en PostgreSQL (${prepared.length} funcionario(s)). Puedes descargar el script PowerShell desde el detalle para sincronizar Department/Office en Microsoft 365.`
        : `Solicitud de traslado ${createdSol.codigo_solicitud} enviada a Dirección de Salud (${prepared.length} funcionario(s)).`
    });
  } catch (err) {
    console.error('[POST TRASLADO SALUD ERROR]:', err);
    res.status(500).json({ error: 'Error creando la solicitud de traslado.' });
  }
});

// Descargar Script PowerShell para TI (LIBERACION o TRASLADO)
app.get('/api/solicitudes-salud/:id/export-ps1', requireAuth, requireSystemAdmin, async (req, res) => {
  try {
    const solId = Number(req.params.id);
    const pool = getPool();
    if (!isPgAvailable() || !pool) return res.status(503).json({ error: 'PostgreSQL no disponible.' });

    const solRes = await pool.query('SELECT * FROM solicitudes_cuentas_salud WHERE id = $1', [solId]);
    if (solRes.rowCount === 0) return res.status(404).json({ error: 'Solicitud no encontrada.' });
    const sol = solRes.rows[0];
    const itRes = await pool.query('SELECT * FROM solicitudes_cuentas_items WHERE solicitud_id = $1 ORDER BY id ASC', [solId]);
    const aprobados = itRes.rows.filter(i => ['APROBADO', 'CREADO_M365', 'LIBERADO', 'TRASLADADO'].includes(i.estado_item));
    if (!aprobados.length) return res.status(400).json({ error: 'No hay funcionarios aprobados en esta solicitud.' });

    const psEsc = (v) => String(v || '').replace(/'/g, "''");
    let psContent = '';
    let filename = '';

    if (sol.tipo_solicitud === 'LIBERACION') {
      filename = `Liberar_Licencias_${sol.codigo_solicitud}.ps1`;
      const rowsBlock = aprobados
        .map(
          it =>
            `  [PSCustomObject]@{ Email='${psEsc(it.correo_sugerido)}'; ObjectId='${psEsc(it.m365_object_id)}'; Nombre='${psEsc(it.nombre_completo)}'; BuzonCompartido=$${it.convertir_buzon_compartido !== false ? 'true' : 'false'} }`
        )
        .join('\r\n');

      psContent = `<#
  CMDS Antofagasta — Script de Liberación de Licencias (Retención 5 Años)
  Solicitud: ${sol.codigo_solicitud} | Establecimiento: ${sol.establecimiento_nombre}
  Ejecución en 2 fases aisladas (Exchange Online -> Microsoft Graph) sin conflicto MSAL.
#>
param([ValidateSet("ALL","EXCHANGE","GRAPH")][string]$Fase = "ALL")
$ErrorActionPreference = "Stop"

$cuentas = @(
${rowsBlock}
)

if ($Fase -eq "ALL") {
  Write-Host "=== ${sol.codigo_solicitud} — Liberación de $($cuentas.Count) cuenta(s) (Retención 5 Años) ===" -ForegroundColor Cyan
  $conShared = @($cuentas | Where-Object { $_.BuzonCompartido })
  if ($conShared.Count -gt 0) {
    Write-Host "[FASE 1/2] Exchange Online: Convertir a Buzón Compartido (conserva correos 5+ años sin licencia)..." -ForegroundColor Yellow
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $PSCommandPath -Fase EXCHANGE
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  }
  Write-Host "[FASE 2/2] Microsoft Graph: Bloquear inicio de sesión y retirar licencias..." -ForegroundColor Cyan
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $PSCommandPath -Fase GRAPH
  exit $LASTEXITCODE
}

if ($Fase -eq "EXCHANGE") {
  Import-Module ExchangeOnlineManagement -ErrorAction Stop
  Connect-ExchangeOnline -ShowBanner:$false
  foreach ($c in ($cuentas | Where-Object { $_.BuzonCompartido })) {
    try {
      Set-Mailbox -Identity $c.Email -Type Shared -ErrorAction Stop
      Write-Host "  [OK SHARED] $($c.Email) convertido a Buzón Compartido." -ForegroundColor Green
    } catch {
      Write-Host "  [WARN SHARED] $($c.Email): $($_.Exception.Message)" -ForegroundColor Yellow
    }
  }
  Disconnect-ExchangeOnline -Confirm:$false -ErrorAction SilentlyContinue
  exit 0
}

if ($Fase -eq "GRAPH") {
  Import-Module Microsoft.Graph.Users -ErrorAction Stop
  Import-Module Microsoft.Graph.Users.Actions -ErrorAction Stop
  Connect-MgGraph -Scopes "User.ReadWrite.All","Organization.Read.All" -NoWelcome
  foreach ($c in $cuentas) {
    try {
      $u = Get-MgUser -UserId $(if ($c.ObjectId) { $c.ObjectId } else { $c.Email }) -Property "Id,UserPrincipalName,AssignedLicenses"
      Update-MgUser -UserId $u.Id -AccountEnabled:$false
      $skus = @($u.AssignedLicenses | ForEach-Object { $_.SkuId.ToString() })
      if ($skus.Count -gt 0) {
        Set-MgUserLicense -UserId $u.Id -AddLicenses @() -RemoveLicenses $skus | Out-Null
      }
      Write-Host "  [OK LIBERADA] $($c.Email) | Bloqueada + $($skus.Count) licencia(s) retiradas." -ForegroundColor Green
    } catch {
      Write-Host "  [ERROR] $($c.Email): $($_.Exception.Message)" -ForegroundColor Red
    }
  }
  Disconnect-MgGraph -ErrorAction SilentlyContinue | Out-Null
  Write-Host "=== Proceso finalizado. Ahora presiona 'Marcar Liberación Completada' en la web. ===" -ForegroundColor Cyan
}
`;
    } else if (sol.tipo_solicitud === 'TRASLADO') {
      filename = `Trasladar_Establecimiento_${sol.codigo_solicitud}.ps1`;
      const rowsBlock = aprobados
        .map(
          it =>
            `  [PSCustomObject]@{ Email='${psEsc(it.correo_sugerido)}'; ObjectId='${psEsc(it.m365_object_id)}'; Destino='${psEsc(normalizeSaludTitle(it.establecimiento_destino_nombre))}' }`
        )
        .join('\r\n');

      psContent = `<#
  CMDS Antofagasta — Script de Traslado de Establecimiento en Microsoft 365
  Solicitud: ${sol.codigo_solicitud} (conserva correo @cmds-salud.cl y licencia intactos)
#>
$ErrorActionPreference = "Stop"
$traslados = @(
${rowsBlock}
)

Import-Module Microsoft.Graph.Users -ErrorAction Stop
Connect-MgGraph -Scopes "User.ReadWrite.All" -NoWelcome

foreach ($t in $traslados) {
  try {
    $uid = if ($t.ObjectId) { $t.ObjectId } else { $t.Email }
    Update-MgUser -UserId $uid -BodyParameter @{ Department = $t.Destino; OfficeLocation = $t.Destino }
    Write-Host "  [OK TRASLADO] $($t.Email) -> $($t.Destino)" -ForegroundColor Green
  } catch {
    Write-Host "  [ERROR] $($t.Email): $($_.Exception.Message)" -ForegroundColor Red
  }
}
Disconnect-MgGraph -ErrorAction SilentlyContinue | Out-Null
Write-Host "=== Traslado en Microsoft 365 finalizado. Presiona 'Marcar Traslado Completado' en la web. ===" -ForegroundColor Cyan
`;
    } else {
      return res.status(400).json({ error: 'El script PowerShell solo aplica a solicitudes de Liberación o Traslado.' });
    }

    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send('\uFEFF' + psContent);
  } catch (err) {
    console.error('[EXPORT PS1 SOLICITUD SALUD ERROR]:', err);
    res.status(500).json({ error: 'Error generando el script PowerShell.' });
  }
});

app.get('/api/solicitudes-salud', requireAuth, async (req, res) => {
  try {
    const state = await getFullState();
    const establecimientosSalud = (state.establecimientos || []).filter(e => e.sector === 'SALUD');
    const pool = getPool();

    let solicitudes = [];
    if (isPgAvailable() && pool) {
      const solRes = await pool.query('SELECT * FROM solicitudes_cuentas_salud ORDER BY created_at DESC, id DESC');
      const itemsRes = await pool.query('SELECT * FROM solicitudes_cuentas_items ORDER BY id ASC');
      const itemsBySol = new Map();
      for (const it of itemsRes.rows) {
        if (!itemsBySol.has(it.solicitud_id)) itemsBySol.set(it.solicitud_id, []);
        itemsBySol.get(it.solicitud_id).push(it);
      }
      solicitudes = solRes.rows.map(s => ({
        ...s,
        items: itemsBySol.get(s.id) || []
      }));
    } else {
      const store = readLocalStore();
      const sols = Array.isArray(store.solicitudes_cuentas_salud) ? store.solicitudes_cuentas_salud : [];
      const its = Array.isArray(store.solicitudes_cuentas_items) ? store.solicitudes_cuentas_items : [];
      solicitudes = sols
        .map(s => ({ ...s, items: its.filter(i => i.solicitud_id === s.id) }))
        .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    }

    // Filtrar según rol: SOLICITANTE_SALUD solo ve su establecimiento (incluye traslados entrantes/salientes)
    if (req.user.rol_acceso === 'SOLICITANTE_SALUD') {
      const myEstId = Number(req.user.establecimiento_id || 0);
      solicitudes = solicitudes.filter(
        s =>
          (myEstId && Number(s.establecimiento_id) === myEstId) ||
          Number(s.solicitante_id) === Number(req.user.id) ||
          (myEstId &&
            (s.items || []).some(
              it => Number(it.establecimiento_origen_id) === myEstId || Number(it.establecimiento_destino_id) === myEstId
            ))
      );
    }

    // Agregar contadores rápidos por licencia asignada por TI
    const enriched = solicitudes.map(s => {
      const approvedCounts = { O365_E3: 0, O365_E1: 0, M365_BUSINESS_BASIC: 0, SIN_ASIGNAR: 0 };
      for (const it of s.items) {
        if (it.estado_item === 'APROBADO' || it.estado_item === 'CREADO_M365') {
          const lApr = it.licencia_aprobada || '';
          if (approvedCounts[lApr] !== undefined) approvedCounts[lApr]++;
          else approvedCounts.SIN_ASIGNAR++;
        }
      }
      return {
        ...s,
        total_items: s.items.length,
        total_aprobados: s.items.filter(i => i.estado_item === 'APROBADO' || i.estado_item === 'CREADO_M365').length,
        resumen_aprobadas: approvedCounts
      };
    });

    // Calcular disponibilidad real de licencias del dominio Salud (cmds-salud.cl)
    // Uniendo Office 365 E1 + Microsoft 365 Business Basic (no Teams) según requerimiento
    const domSalud = (state.dominios || []).find(d => String(d.dominio || '').toLowerCase() === 'cmds-salud.cl');
    const tipoById = new Map((state.tipos_licencia || []).map(t => [t.id, t]));
    const activeByCupo = new Map();
    for (const a of state.asignaciones_licencia || []) {
      if (a.estado === 'ACTIVA') {
        activeByCupo.set(a.cupo_licencia_id, (activeByCupo.get(a.cupo_licencia_id) || 0) + 1);
      }
    }
    const getPoolStats = (skuCodes) => {
      const codes = Array.isArray(skuCodes) ? skuCodes : [skuCodes];
      const cupo = (state.cupos_licencia || []).find(c => {
        const t = tipoById.get(c.tipo_licencia_id);
        const matchDom = domSalud ? c.dominio_id === domSalud.id : true;
        return matchDom && t && codes.includes(t.codigo_sku);
      });
      if (!cupo) return { total: 0, asignadas: 0, disponibles: 0 };
      const total = Number(cupo.total_licencias || 0);
      const asignadas = Number(activeByCupo.get(cupo.id) || 0);
      return { total, asignadas, disponibles: Math.max(0, total - asignadas) };
    };
    const e3Stats = getPoolStats('O365_E3');
    const e1Stats = getPoolStats('O365_E1');
    const basicStats = getPoolStats(['M365_BUS_BASIC', 'M365_BUSINESS_BASIC']);
    const disponibilidadSalud = {
      e3: e3Stats,
      e1_unificada: {
        total: e1Stats.total + basicStats.total,
        asignadas: e1Stats.asignadas + basicStats.asignadas,
        disponibles: e1Stats.disponibles + basicStats.disponibles,
        detalle_e1: e1Stats,
        detalle_basic: basicStats
      }
    };

    const dbCurrentUser = (state.usuarios_sistema || []).find(u => Number(u.id) === Number(req.user.id));
    const userEstId = dbCurrentUser?.establecimiento_id || req.user.establecimiento_id || null;
    const establecimientoAsignado = userEstId
      ? establecimientosSalud.find(e => Number(e.id) === Number(userEstId)) || null
      : null;

    // Mini-Dashboard del Establecimiento asignado (cuentas, licencias por tipo y top cargos)
    let resumenEstablecimiento = null;
    if (establecimientoAsignado) {
      const cupoByIdMap = new Map((state.cupos_licencia || []).map(c => [c.id, c]));
      const activeAsigsByUser = new Map();
      for (const a of state.asignaciones_licencia || []) {
        if (a.estado !== 'ACTIVA') continue;
        if (!activeAsigsByUser.has(a.usuario_id)) activeAsigsByUser.set(a.usuario_id, []);
        activeAsigsByUser.get(a.usuario_id).push(a);
      }

      const estUsers = (state.usuarios_m365 || []).filter(
        u => Number(u.establecimiento_id) === Number(establecimientoAsignado.id)
      );
      let activos = 0;
      let bloqueados = 0;
      let licE3 = 0;
      let licE1 = 0;
      let licBasic = 0;
      let sinLicencia = 0;
      const cargosCount = {};

      for (const u of estUsers) {
        if (u.cuenta_bloqueada) bloqueados++;
        if (u.estado_cuenta === 'ACTIVO') activos++;
        const asigs = activeAsigsByUser.get(u.id) || [];
        if (asigs.length === 0) {
          if (u.estado_cuenta === 'ACTIVO') sinLicencia++;
        } else {
          for (const a of asigs) {
            const cupo = cupoByIdMap.get(a.cupo_licencia_id);
            const tipo = cupo ? tipoById.get(cupo.tipo_licencia_id) : null;
            const sku = tipo ? tipo.codigo_sku : '';
            if (sku === 'O365_E3') licE3++;
            else if (sku === 'O365_E1') licE1++;
            else if (sku === 'M365_BUS_BASIC' || sku === 'M365_BUSINESS_BASIC') licBasic++;
          }
        }
        if (u.estado_cuenta === 'ACTIVO') {
          const cargoLim = String(u.cargo || 'Sin cargo especificado').trim() || 'Sin cargo especificado';
          cargosCount[cargoLim] = (cargosCount[cargoLim] || 0) + 1;
        }
      }

      const allCargosSorted = Object.entries(cargosCount)
        .map(([cargo, cantidad]) => ({ cargo, cantidad }))
        .sort((a, b) => b.cantidad - a.cantidad);
      const topCargos = allCargosSorted.slice(0, 6);
      const topSum = topCargos.reduce((acc, c) => acc + c.cantidad, 0);
      const otrosCargosCantidad = Math.max(0, activos - topSum);

      resumenEstablecimiento = {
        establecimiento_id: establecimientoAsignado.id,
        codigo_unidad: establecimientoAsignado.codigo_unidad,
        nombre: establecimientoAsignado.nombre,
        total_cuentas: estUsers.length,
        cuentas_activas: activos,
        cuentas_bloqueadas: bloqueados,
        licencias_e3: licE3,
        licencias_e1_unificadas: licE1 + licBasic,
        licencias_e1: licE1,
        licencias_basic: licBasic,
        sin_licencia: sinLicencia,
        top_cargos: topCargos,
        todos_cargos: allCargosSorted,
        otros_cargos_cantidad: otrosCargosCantidad,
        total_cargos_distintos: allCargosSorted.length
      };
    }

    const notifCfg = await getNotifSaludConfig();

    res.json({
      solicitudes: enriched,
      establecimientos_salud: establecimientosSalud,
      establecimiento_asignado: establecimientoAsignado,
      resumen_establecimiento: resumenEstablecimiento,
      disponibilidad_salud: disponibilidadSalud,
      cc_credenciales_default: notifCfg.correos_cc_credenciales || '',
      db_connected: isPgAvailable(),
      permisos: {
        puede_crear: canCreateSolicitudSalud(req.user),
        puede_aprobar: canApproveSolicitudSalud(req.user),
        puede_exportar_ti: req.user.rol_acceso === 'ADMIN_SISTEMA'
      }
    });
  } catch (err) {
    console.error('[GET SOLICITUDES SALUD ERROR]:', err);
    res.status(500).json({ error: 'Error cargando las solicitudes de cuentas de Salud.' });
  }
});

app.get('/api/solicitudes-salud/plantilla-excel', requireAuth, (req, res) => {
  try {
    const ejemplo = [
      {
        Nombres: 'JUAN CARLOS',
        Apellidos: 'PEREZ SOTO',
        Cargo: 'Cirujano Dentista',
        Observacion: 'Nuevo ingreso dotación clínica'
      },
      {
        Nombres: 'MARIA IGNACIA',
        Apellidos: 'GONZALEZ RUIZ',
        Cargo: 'Auxiliar de Servicio',
        Observacion: 'Reemplazo turno CESFAM'
      }
    ];
    const instrucciones = [
      { Instrucciones_Importantes: '1. Complete únicamente las columnas: Nombres, Apellidos, Cargo y Observacion en la hoja SOLICITUD_CUENTAS_SALUD.' },
      { Instrucciones_Importantes: '2. El correo @cmds-salud.cl y el tipo de licencia serán asignados automáticamente por el sistema y TI.' }
    ];
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(ejemplo);
    ws['!cols'] = [{ wch: 26 }, { wch: 26 }, { wch: 28 }, { wch: 36 }];
    XLSX.utils.book_append_sheet(wb, ws, 'SOLICITUD_CUENTAS_SALUD');

    const wsInst = XLSX.utils.json_to_sheet(instrucciones);
    wsInst['!cols'] = [{ wch: 95 }];
    XLSX.utils.book_append_sheet(wb, wsInst, 'INSTRUCCIONES');

    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Disposition', 'attachment; filename="Plantilla_Solicitud_Cuentas_Salud_CMDS.xlsx"');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(buf);
  } catch (err) {
    console.error('[PLANTILLA SOLICITUD SALUD ERROR]:', err);
    res.status(500).json({ error: 'Error generando la plantilla Excel.' });
  }
});

app.post('/api/solicitudes-salud/parse-excel', requireAuth, upload.single('archivo'), async (req, res) => {
  try {
    if (!canCreateSolicitudSalud(req.user)) {
      return res.status(403).json({ error: 'No tiene permisos para cargar solicitudes de Salud.' });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'Debe adjuntar un archivo Excel (.xlsx, .xls) o CSV.' });
    }

    const wb = XLSX.read(req.file.buffer, { type: 'buffer' });
    const targetSheetName =
      wb.SheetNames.find(n => n.toUpperCase().includes('SOLICITUD')) || wb.SheetNames[0];
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[targetSheetName], { defval: '' });
    if (!rows.length) {
      return res.status(400).json({ error: 'El archivo cargado no contiene filas de datos.' });
    }

    const state = await getFullState();
    const existingSet = new Set();
    for (const u of state.usuarios_m365 || []) {
      if (u.email) existingSet.add(String(u.email).toLowerCase());
      if (u.email_alias) existingSet.add(String(u.email_alias).toLowerCase());
    }

    const getCol = (r, keys) => {
      const lower = {};
      for (const [k, v] of Object.entries(r)) {
        lower[String(k).trim().toLowerCase()] = v;
      }
      for (const k of keys) {
        const val = lower[k.toLowerCase()];
        if (val !== undefined && val !== null && String(val).trim() !== '') {
          return String(val).trim();
        }
      }
      return '';
    };

    const items = [];
    const warnings = [];

    rows.forEach((r, idx) => {
      let nombres = getCol(r, ['nombres', 'nombre', 'first name', 'givenname']);
      let apellidos = getCol(r, ['apellidos', 'apellido', 'last name', 'surname']);
      const nombreCompletoRaw = getCol(r, ['nombre completo', 'nombre_completo', 'display name', 'funcionario']);

      if (!nombres && !apellidos && nombreCompletoRaw) {
        const parts = nombreCompletoRaw.trim().split(/\s+/);
        if (parts.length >= 3) {
          nombres = parts.slice(0, parts.length - 2).join(' ');
          apellidos = parts.slice(parts.length - 2).join(' ');
        } else {
          nombres = parts[0] || '';
          apellidos = parts.slice(1).join(' ');
        }
      }

      if (!nombres || !apellidos) {
        warnings.push(`Fila ${idx + 2}: omitida por faltar Nombres o Apellidos.`);
        return;
      }

      const nombresNorm = normalizeSaludUpper(nombres);
      const apellidosNorm = normalizeSaludUpper(apellidos);
      const nombreCompleto = `${nombresNorm} ${apellidosNorm}`.trim();
      const rut = getCol(r, ['rut', 'run']);
      const cargo = normalizeSaludTitle(getCol(r, ['cargo', 'puesto', 'title', 'funcion', 'función']));
      const licRaw = getCol(r, ['licencia_solicitada', 'licencia solicitada', 'licencia', 'tipo_licencia', 'plan']);
      const licencia = normalizeLicenciaSalud(licRaw);
      const telOficina = getCol(r, ['telefono_oficina', 'teléfono de la oficina', 'telefono', 'anexo']);
      const telMovil = getCol(r, ['telefono_movil', 'teléfono móvil', 'celular', 'movil']);
      const correoAlt = getCol(r, ['correo_alternativo', 'correo alternativo', 'email_personal']);
      const observacion = getCol(r, ['observacion', 'observación', 'justificacion', 'justificación', 'comentario']);
      const correoSugerido = generarCorreoSaludSinColision(nombresNorm, apellidosNorm, existingSet);

      items.push({
        rut,
        nombres: nombresNorm,
        apellidos: apellidosNorm,
        nombre_completo: nombreCompleto,
        cargo,
        licencia_solicitada: licencia,
        correo_sugerido: correoSugerido,
        telefono_oficina: telOficina,
        telefono_movil: telMovil,
        correo_alternativo: correoAlt,
        observacion
      });
    });

    if (!items.length) {
      return res.status(400).json({ error: 'No se encontraron filas válidas con Nombres y Apellidos.' });
    }

    res.json({
      status: 'ok',
      total: items.length,
      items,
      warnings
    });
  } catch (err) {
    console.error('[PARSE EXCEL SOLICITUD SALUD ERROR]:', err);
    res.status(500).json({ error: 'Error leyendo el archivo Excel de solicitud.' });
  }
});

app.post('/api/solicitudes-salud', requireAuth, requirePostgresForWrite, async (req, res) => {
  try {
    if (!canCreateSolicitudSalud(req.user)) {
      return res.status(403).json({ error: 'No tiene permisos para crear solicitudes de cuentas de Salud.' });
    }
    const { establecimiento_id, observacion_solicitante, items } = req.body;
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'Debe incluir al menos un funcionario en la solicitud.' });
    }

    const state = await getFullState();
    const dbCurrentUser = (state.usuarios_sistema || []).find(u => Number(u.id) === Number(req.user.id));
    const lockedEstId = dbCurrentUser?.establecimiento_id || req.user.establecimiento_id || null;
    const estId =
      req.user.rol_acceso === 'SOLICITANTE_SALUD'
        ? Number(lockedEstId || 0)
        : Number(establecimiento_id || 0);

    const estObj = (state.establecimientos || []).find(e => Number(e.id) === estId && e.sector === 'SALUD');
    if (!estObj) {
      return res.status(400).json({ error: 'Debe seleccionar un establecimiento válido del Área de Salud.' });
    }

    const existingSet = new Set();
    for (const u of state.usuarios_m365 || []) {
      if (u.email) existingSet.add(String(u.email).toLowerCase());
      if (u.email_alias) existingSet.add(String(u.email_alias).toLowerCase());
    }

    const deptoOficial = normalizeSaludTitle(estObj.nombre);
    const preparedItems = items
      .map(it => {
        const nombres = normalizeSaludUpper(it.nombres);
        const apellidos = normalizeSaludUpper(it.apellidos);
        if (!nombres || !apellidos) return null;
        const nombreCompleto = `${nombres} ${apellidos}`.trim();
        let correo = String(it.correo_sugerido || '').trim().toLowerCase();
        if (!correo || !correo.endsWith('@cmds-salud.cl')) {
          correo = generarCorreoSaludSinColision(nombres, apellidos, existingSet);
        } else {
          existingSet.add(correo);
        }
        return {
          rut: String(it.rut || '').trim(),
          nombres,
          apellidos,
          nombre_completo: nombreCompleto,
          cargo: normalizeSaludTitle(it.cargo || ''),
          departamento: deptoOficial,
          telefono_oficina: String(it.telefono_oficina || '').trim(),
          telefono_movil: String(it.telefono_movil || '').trim(),
          correo_alternativo: String(it.correo_alternativo || '').trim().toLowerCase(),
          correo_sugerido: correo,
          licencia_solicitada: 'PENDIENTE_TI',
          observacion: String(it.observacion || '').trim()
        };
      })
      .filter(Boolean);

    if (!preparedItems.length) {
      return res.status(400).json({ error: 'Ningún registro tiene Nombres y Apellidos válidos.' });
    }

    const nowIso = new Date().toISOString();
    const year = new Date().getFullYear();
    const pool = getPool();
    let createdSol = null;

    if (isPgAvailable() && pool) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const cntRes = await client.query('SELECT COALESCE(MAX(id), 0)::int + 1 AS next_num FROM solicitudes_cuentas_salud');
        const codigo = `SOL-SALUD-${year}-${String(cntRes.rows[0].next_num).padStart(4, '0')}`;

        const solIns = await client.query(
          `INSERT INTO solicitudes_cuentas_salud
           (codigo_solicitud, establecimiento_id, establecimiento_nombre, solicitante_id, solicitante_username, solicitante_nombre, solicitante_email, estado, observacion_solicitante, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'PENDIENTE_APROBACION', $8, $9, $9)
           RETURNING *`,
          [
            codigo,
            estObj.id,
            estObj.nombre,
            req.user.id,
            req.user.username,
            req.user.nombre_completo,
            req.user.email || '',
            String(observacion_solicitante || '').trim(),
            nowIso
          ]
        );
        createdSol = solIns.rows[0];

        for (const pi of preparedItems) {
          await client.query(
            `INSERT INTO solicitudes_cuentas_items
             (solicitud_id, rut, nombres, apellidos, nombre_completo, cargo, departamento, telefono_oficina, telefono_movil, correo_alternativo, correo_sugerido, licencia_solicitada, licencia_aprobada, estado_item, observacion, created_at, updated_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'','PENDIENTE',$13,$14,$14)`,
            [
              createdSol.id,
              pi.rut,
              pi.nombres,
              pi.apellidos,
              pi.nombre_completo,
              pi.cargo,
              pi.departamento,
              pi.telefono_oficina,
              pi.telefono_movil,
              pi.correo_alternativo,
              pi.correo_sugerido,
              pi.licencia_solicitada,
              pi.observacion,
              nowIso
            ]
          );
        }
        await client.query('COMMIT');
      } catch (txErr) {
        await client.query('ROLLBACK');
        throw txErr;
      } finally {
        client.release();
      }
    } else {
      const store = readLocalStore();
      if (!Array.isArray(store.solicitudes_cuentas_salud)) store.solicitudes_cuentas_salud = [];
      if (!Array.isArray(store.solicitudes_cuentas_items)) store.solicitudes_cuentas_items = [];
      const nextSolId = store.solicitudes_cuentas_salud.reduce((m, x) => Math.max(m, x.id || 0), 0) + 1;
      let nextItemId = store.solicitudes_cuentas_items.reduce((m, x) => Math.max(m, x.id || 0), 0) + 1;
      const codigo = `SOL-SALUD-${year}-${String(nextSolId).padStart(4, '0')}`;
      createdSol = {
        id: nextSolId,
        codigo_solicitud: codigo,
        establecimiento_id: estObj.id,
        establecimiento_nombre: estObj.nombre,
        solicitante_id: req.user.id,
        solicitante_username: req.user.username,
        solicitante_nombre: req.user.nombre_completo,
        solicitante_email: req.user.email || '',
        estado: 'PENDIENTE_APROBACION',
        observacion_solicitante: String(observacion_solicitante || '').trim(),
        created_at: nowIso,
        updated_at: nowIso
      };
      store.solicitudes_cuentas_salud.unshift(createdSol);
      for (const pi of preparedItems) {
        store.solicitudes_cuentas_items.push({
          id: nextItemId++,
          solicitud_id: createdSol.id,
          ...pi,
          licencia_aprobada: pi.licencia_solicitada,
          estado_item: 'PENDIENTE',
          created_at: nowIso,
          updated_at: nowIso
        });
      }
      writeLocalStore(store);
    }

    const ip = String(req.headers['x-forwarded-for'] || req.ip || req.socket.remoteAddress || '127.0.0.1').split(',')[0].trim();
    await registrarAuditoria(
      req.user.username,
      'CREAR_SOLICITUD_SALUD',
      ip,
      true,
      `Solicitud ${createdSol.codigo_solicitud} (${estObj.nombre}) con ${preparedItems.length} cuenta(s)`
    );

    // Notificación automática en segundo plano a Dirección de Salud (destinatarios configurables)
    getNotifSaludConfig()
      .then(cfg => {
        const destAprob = parseEmailList(cfg.correos_aprobadores_salud);
        if (!cfg.notificar_nueva_solicitud || destAprob.length === 0) return;
        const subject = `[CMDS Salud] Nueva Solicitud de Cuentas M365 — ${estObj.nombre} (${createdSol.codigo_solicitud})`;
        const htmlBody = `
          <div style="font-family: Segoe UI, Arial, sans-serif; color: #1e293b; max-width: 660px; line-height: 1.5;">
            <div style="background: #016098; color: #ffffff; padding: 16px 20px; border-radius: 10px 10px 0 0;">
              <h2 style="margin: 0; font-size: 17px;">Nueva Solicitud de Creación de Cuentas Salud</h2>
              <p style="margin: 4px 0 0; font-size: 12px; opacity: 0.9;">Sistema de Control de Licencias Microsoft 365 — CMDS Antofagasta</p>
            </div>
            <div style="border: 1px solid #e2e8f0; border-top: none; padding: 18px 20px; border-radius: 0 0 10px 10px;">
              <p>Se ha ingresado una nueva solicitud pendiente de revisión y aprobación por <strong>Dirección de Salud</strong>:</p>
              <ul style="background: #f8fafc; padding: 12px 24px; border-radius: 8px; border: 1px solid #e2e8f0; font-size: 13px;">
                <li><strong>Código:</strong> ${createdSol.codigo_solicitud}</li>
                <li><strong>Establecimiento:</strong> ${estObj.nombre}</li>
                <li><strong>Solicitado por:</strong> ${req.user.nombre_completo} (${req.user.username})</li>
                <li><strong>Cantidad de funcionarios:</strong> ${preparedItems.length} cuenta(s)</li>
                ${createdSol.observacion_solicitante ? `<li><strong>Observación:</strong> ${createdSol.observacion_solicitante}</li>` : ''}
              </ul>
              <p style="font-size: 13px;">Ingrese a la plataforma en <strong>Solicitudes Cuentas Salud</strong> para revisar y aprobar o rechazar este requerimiento.</p>
            </div>
          </div>`;
        return sendGraphMailWithAttachment({
          toEmails: destAprob,
          subject,
          htmlBody
        });
      })
      .catch(mailErr => console.warn('[NOTIF NUEVA SOLICITUD SALUD ERROR]:', mailErr.message));

    res.status(201).json({
      status: 'ok',
      solicitud: createdSol,
      message: `Solicitud ${createdSol.codigo_solicitud} enviada a Dirección de Salud (${preparedItems.length} cuenta(s)).`
    });
  } catch (err) {
    console.error('[POST SOLICITUD SALUD ERROR]:', err);
    res.status(500).json({ error: 'Error al guardar la solicitud de cuentas.' });
  }
});

app.post('/api/solicitudes-salud/:id/revisar', requireAuth, requirePostgresForWrite, async (req, res) => {
  try {
    if (!canApproveSolicitudSalud(req.user)) {
      return res.status(403).json({ error: 'Solo Dirección de Salud o Administración TI puede aprobar o rechazar solicitudes.' });
    }
    const solId = Number(req.params.id);
    const { accion, observacion_aprobacion, items_revision } = req.body;
    if (!['APROBAR', 'RECHAZAR'].includes(String(accion || '').toUpperCase())) {
      return res.status(400).json({ error: 'La acción debe ser APROBAR o RECHAZAR.' });
    }
    const accionUpper = String(accion).toUpperCase();
    const nuevoEstado = accionUpper === 'APROBAR' ? 'APROBADA_SALUD' : 'RECHAZADA';
    const nowIso = new Date().toISOString();
    const pool = getPool();

    const revMap = new Map();
    if (Array.isArray(items_revision)) {
      for (const ir of items_revision) {
        revMap.set(Number(ir.id), ir);
      }
    }

    let solReviewed = null;
    let totalAprobItems = 0;
    let totalRechItems = 0;

    if (isPgAvailable() && pool) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const check = await client.query('SELECT * FROM solicitudes_cuentas_salud WHERE id = $1', [solId]);
        if (check.rowCount === 0) {
          await client.query('ROLLBACK');
          return res.status(404).json({ error: 'Solicitud no encontrada.' });
        }
        if (check.rows[0].estado === 'COMPLETADA') {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'Esta solicitud ya fue completada por TI y no puede modificarse.' });
        }
        solReviewed = check.rows[0];

        await client.query(
          `UPDATE solicitudes_cuentas_salud
           SET estado = $1, aprobador_id = $2, aprobador_nombre = $3, fecha_aprobacion = $4, observacion_aprobacion = $5, updated_at = $4
           WHERE id = $6`,
          [nuevoEstado, req.user.id, req.user.nombre_completo, nowIso, String(observacion_aprobacion || '').trim(), solId]
        );

        const itsRes = await client.query('SELECT * FROM solicitudes_cuentas_items WHERE solicitud_id = $1', [solId]);
        for (const it of itsRes.rows) {
          const rev = revMap.get(it.id);
          const itemEstado =
            accionUpper === 'RECHAZAR'
              ? 'RECHAZADO'
              : rev && rev.estado_item === 'RECHAZADO'
              ? 'RECHAZADO'
              : 'APROBADO';
          if (itemEstado === 'APROBADO') totalAprobItems++;
          else totalRechItems++;
          const correoFinal = rev && rev.correo_sugerido ? String(rev.correo_sugerido).trim().toLowerCase() : it.correo_sugerido;

          await client.query(
            `UPDATE solicitudes_cuentas_items
             SET estado_item = $1, correo_sugerido = $2, updated_at = $3
             WHERE id = $4`,
            [itemEstado, correoFinal, nowIso, it.id]
          );
        }
        await client.query('COMMIT');
      } catch (txErr) {
        await client.query('ROLLBACK');
        throw txErr;
      } finally {
        client.release();
      }
    } else {
      const store = readLocalStore();
      const sol = (store.solicitudes_cuentas_salud || []).find(s => s.id === solId);
      if (!sol) return res.status(404).json({ error: 'Solicitud no encontrada.' });
      solReviewed = sol;
      sol.estado = nuevoEstado;
      sol.aprobador_id = req.user.id;
      sol.aprobador_nombre = req.user.nombre_completo;
      sol.fecha_aprobacion = nowIso;
      sol.observacion_aprobacion = String(observacion_aprobacion || '').trim();
      sol.updated_at = nowIso;
      for (const it of (store.solicitudes_cuentas_items || []).filter(i => i.solicitud_id === solId)) {
        const rev = revMap.get(it.id);
        it.estado_item =
          accionUpper === 'RECHAZAR'
            ? 'RECHAZADO'
            : rev && rev.estado_item === 'RECHAZADO'
            ? 'RECHAZADO'
            : 'APROBADO';
        if (it.estado_item === 'APROBADO') totalAprobItems++;
        else totalRechItems++;
        if (rev && rev.licencia_aprobada) it.licencia_aprobada = normalizeLicenciaSalud(rev.licencia_aprobada);
        if (rev && rev.correo_sugerido) it.correo_sugerido = String(rev.correo_sugerido).trim().toLowerCase();
        it.updated_at = nowIso;
      }
      writeLocalStore(store);
    }

    const ip = String(req.headers['x-forwarded-for'] || req.ip || req.socket.remoteAddress || '127.0.0.1').split(',')[0].trim();
    await registrarAuditoria(
      req.user.username,
      'REVISAR_SOLICITUD_SALUD',
      ip,
      true,
      `Solicitud #${solId} marcada como ${nuevoEstado}`
    );

    // Notificación automática en segundo plano al Director solicitante Y al Departamento de TI
    if (solReviewed) {
      getNotifSaludConfig()
        .then(async cfg => {
          if (!cfg.notificar_resolucion_salud) return;
          const esAprobada = accionUpper === 'APROBAR';
          const badgeColor = esAprobada ? '#059669' : '#e11d48';
          const tipoLabel =
            solReviewed.tipo_solicitud === 'LIBERACION'
              ? 'Liberación de Licencias'
              : solReviewed.tipo_solicitud === 'TRASLADO'
              ? 'Traslado de Establecimiento'
              : 'Creación de Cuentas';
          const estadoTexto = esAprobada ? 'APROBADA por Dirección de Salud' : 'RECHAZADA por Dirección de Salud';
          const obsTexto = String(observacion_aprobacion || '').trim();

          // 1) Correo al Director solicitante
          const dirEmail = parseEmailList(solReviewed.solicitante_email || solReviewed.solicitante_username);
          if (dirEmail.length > 0) {
            await sendGraphMailWithAttachment({
              toEmails: dirEmail,
              subject: `[CMDS Salud — ${tipoLabel}] Solicitud ${solReviewed.codigo_solicitud} ${esAprobada ? 'APROBADA' : 'RECHAZADA'} — ${solReviewed.establecimiento_nombre}`,
              htmlBody: `
                <div style="font-family: Segoe UI, Arial, sans-serif; color: #1e293b; max-width: 660px; line-height: 1.5;">
                  <div style="background: ${badgeColor}; color: #ffffff; padding: 16px 20px; border-radius: 10px 10px 0 0;">
                    <h2 style="margin: 0; font-size: 17px;">Solicitud ${estadoTexto}</h2>
                    <p style="margin: 4px 0 0; font-size: 12px; opacity: 0.95;">${solReviewed.codigo_solicitud} — ${solReviewed.establecimiento_nombre}</p>
                  </div>
                  <div style="border: 1px solid #e2e8f0; border-top: none; padding: 18px 20px; border-radius: 0 0 10px 10px;">
                    <p>Estimado/a Director/a${solReviewed.solicitante_nombre ? ` <strong>${solReviewed.solicitante_nombre}</strong>` : ''}:</p>
                    <p>Informamos que su solicitud de creación de cuentas <strong>${solReviewed.codigo_solicitud}</strong> ha sido <strong>${estadoTexto}</strong> por <strong>${req.user.nombre_completo}</strong>.</p>
                    <ul style="background: #f8fafc; padding: 12px 24px; border-radius: 8px; border: 1px solid #e2e8f0; font-size: 13px;">
                      <li><strong>Cuentas aprobadas:</strong> ${totalAprobItems}</li>
                      ${totalRechItems > 0 ? `<li><strong>Cuentas rechazadas:</strong> ${totalRechItems}</li>` : ''}
                      ${obsTexto ? `<li><strong>Observación de Dirección de Salud:</strong> ${obsTexto}</li>` : ''}
                    </ul>
                    <p style="font-size: 13px;">${
                      esAprobada
                        ? 'Su solicitud ya fue derivada automáticamente al <strong>Departamento de Informática (TI)</strong> para la creación de las cuentas y entrega de credenciales.'
                        : 'Si requiere reingresar la solicitud con correcciones, puede hacerlo desde la plataforma.'
                    }</p>
                  </div>
                </div>`
            }).catch(e => console.warn('[NOTIF RESOLUCION DIRECTOR ERROR]:', e.message));
          }

          // 2) Correo al Departamento de TI
          const tiEmails = parseEmailList(cfg.correos_ti);
          if (tiEmails.length > 0) {
            await sendGraphMailWithAttachment({
              toEmails: tiEmails,
              subject: `[TI — Acción Requerida] Solicitud ${solReviewed.codigo_solicitud} ${esAprobada ? 'APROBADA' : 'RECHAZADA'} (${solReviewed.establecimiento_nombre})`,
              htmlBody: `
                <div style="font-family: Segoe UI, Arial, sans-serif; color: #1e293b; max-width: 660px; line-height: 1.5;">
                  <div style="background: #016098; color: #ffffff; padding: 16px 20px; border-radius: 10px 10px 0 0;">
                    <h2 style="margin: 0; font-size: 17px;">Notificación a TI — Solicitud ${esAprobada ? 'Lista para Crear Cuentas' : 'Rechazada'}</h2>
                    <p style="margin: 4px 0 0; font-size: 12px; opacity: 0.9;">${solReviewed.codigo_solicitud} — ${solReviewed.establecimiento_nombre}</p>
                  </div>
                  <div style="border: 1px solid #e2e8f0; border-top: none; padding: 18px 20px; border-radius: 0 0 10px 10px;">
                    <p>Dirección de Salud (<strong>${req.user.nombre_completo}</strong>) ha marcado la solicitud <strong>${solReviewed.codigo_solicitud}</strong> como <strong>${estadoTexto}</strong>.</p>
                    <ul style="background: #f8fafc; padding: 12px 24px; border-radius: 8px; border: 1px solid #e2e8f0; font-size: 13px;">
                      <li><strong>Establecimiento:</strong> ${solReviewed.establecimiento_nombre}</li>
                      <li><strong>Director solicitante:</strong> ${solReviewed.solicitante_nombre} (${solReviewed.solicitante_email || solReviewed.solicitante_username})</li>
                      <li><strong>Cuentas aprobadas para crear:</strong> ${totalAprobItems}</li>
                      ${obsTexto ? `<li><strong>Observación:</strong> ${obsTexto}</li>` : ''}
                    </ul>
                    <p style="font-size: 13px;">${
                      esAprobada
                        ? 'Ingrese al módulo <strong>Solicitudes Cuentas Salud</strong> en la plataforma para asignar las licencias (E3 / E1 / Basic), descargar los CSV oficiales de Microsoft 365 y enviar las credenciales.'
                        : 'No se requiere acción de creación en Microsoft 365.'
                    }</p>
                  </div>
                </div>`
            }).catch(e => console.warn('[NOTIF RESOLUCION TI ERROR]:', e.message));
          }
        })
        .catch(mailErr => console.warn('[NOTIF RESOLUCION SALUD ERROR]:', mailErr.message));
    }

    res.json({
      status: 'ok',
      estado: nuevoEstado,
      message:
        accionUpper === 'APROBAR'
          ? 'Solicitud aprobada por Dirección de Salud y derivada a TI para descarga CSV e importación en Microsoft 365.'
          : 'Solicitud rechazada y notificada en bandeja.'
    });
  } catch (err) {
    console.error('[REVISAR SOLICITUD SALUD ERROR]:', err);
    res.status(500).json({ error: 'Error al procesar la revisión de la solicitud.' });
  }
});

app.put('/api/solicitudes-salud/:id/licencias-ti', requireAuth, requireSystemAdmin, requirePostgresForWrite, async (req, res) => {
  try {
    const solId = Number(req.params.id);
    const { items } = req.body;
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'Debe enviar las licencias asignadas por TI.' });
    }
    const nowIso = new Date().toISOString();
    const pool = getPool();

    if (isPgAvailable() && pool) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const it of items) {
          const licVal = it.licencia_aprobada ? normalizeLicenciaSalud(it.licencia_aprobada) : '';
          const correoVal = it.correo_sugerido ? String(it.correo_sugerido).trim().toLowerCase() : null;
          if (correoVal) {
            await client.query(
              `UPDATE solicitudes_cuentas_items
               SET licencia_aprobada = $1, correo_sugerido = $2, updated_at = $3
               WHERE id = $4 AND solicitud_id = $5`,
              [licVal, correoVal, nowIso, Number(it.id), solId]
            );
          } else {
            await client.query(
              `UPDATE solicitudes_cuentas_items
               SET licencia_aprobada = $1, updated_at = $2
               WHERE id = $3 AND solicitud_id = $4`,
              [licVal, nowIso, Number(it.id), solId]
            );
          }
        }
        await client.query(`UPDATE solicitudes_cuentas_salud SET updated_at = $1 WHERE id = $2`, [nowIso, solId]);
        await client.query('COMMIT');
      } catch (txErr) {
        await client.query('ROLLBACK');
        throw txErr;
      } finally {
        client.release();
      }
    } else {
      const store = readLocalStore();
      const map = new Map(items.map(i => [Number(i.id), i]));
      for (const row of (store.solicitudes_cuentas_items || []).filter(i => i.solicitud_id === solId)) {
        const upd = map.get(row.id);
        if (upd) {
          row.licencia_aprobada = upd.licencia_aprobada ? normalizeLicenciaSalud(upd.licencia_aprobada) : '';
          if (upd.correo_sugerido) row.correo_sugerido = String(upd.correo_sugerido).trim().toLowerCase();
          row.updated_at = nowIso;
        }
      }
      writeLocalStore(store);
    }

    res.json({ status: 'ok', message: 'Licencias asignadas por TI guardadas correctamente.' });
  } catch (err) {
    console.error('[PUT LICENCIAS TI ERROR]:', err);
    res.status(500).json({ error: 'Error guardando las licencias asignadas por TI.' });
  }
});

app.get('/api/solicitudes-salud/:id/export-m365-csv', requireAuth, requireSystemAdmin, async (req, res) => {
  try {
    const solId = Number(req.params.id);
    const licenciaFiltro = String(req.query.licencia || 'TODAS').toUpperCase();
    const pool = getPool();

    let sol = null;
    let items = [];
    if (isPgAvailable() && pool) {
      const solRes = await pool.query('SELECT * FROM solicitudes_cuentas_salud WHERE id = $1', [solId]);
      if (solRes.rowCount === 0) return res.status(404).json({ error: 'Solicitud no encontrada.' });
      sol = solRes.rows[0];
      const itRes = await pool.query('SELECT * FROM solicitudes_cuentas_items WHERE solicitud_id = $1 ORDER BY id ASC', [solId]);
      items = itRes.rows;
    } else {
      const store = readLocalStore();
      sol = (store.solicitudes_cuentas_salud || []).find(s => s.id === solId);
      if (!sol) return res.status(404).json({ error: 'Solicitud no encontrada.' });
      items = (store.solicitudes_cuentas_items || []).filter(i => i.solicitud_id === solId);
    }

    if (sol.estado !== 'APROBADA_SALUD' && sol.estado !== 'COMPLETADA') {
      return res.status(400).json({ error: 'Solo se puede exportar el CSV oficial de solicitudes aprobadas por Dirección de Salud.' });
    }

    let filtrados = items.filter(i => i.estado_item === 'APROBADO' || i.estado_item === 'CREADO_M365');
    if (licenciaFiltro !== 'TODAS') {
      filtrados = filtrados.filter(i => (i.licencia_aprobada || '') === licenciaFiltro);
    }
    if (!filtrados.length) {
      return res.status(400).json({ error: 'No hay cuentas aprobadas para la licencia seleccionada.' });
    }

    // Formato EXACTO oficial de Microsoft 365 Admin Center (Import_User_Sample.csv — 16 columnas)
    const header =
      'Nombre de usuario,Nombre,Apellido,Nombre para mostrar,Puesto,Departamento,Número del trabajo,Teléfono de la oficina,Teléfono móvil,Fax,Dirección de correo electrónico alternativa,Dirección,Ciudad,Estado o provincia,Código postal,País o región';
    const lines = [header];

    for (const it of filtrados) {
      lines.push(
        [
          csvEscapeField(it.correo_sugerido),
          csvEscapeField(it.nombres),
          csvEscapeField(it.apellidos),
          csvEscapeField(it.nombre_completo),
          csvEscapeField(it.cargo || ''),
          csvEscapeField(it.departamento || normalizeSaludTitle(sol.establecimiento_nombre)),
          csvEscapeField(it.departamento || normalizeSaludTitle(sol.establecimiento_nombre)),
          csvEscapeField(it.telefono_oficina || ''),
          csvEscapeField(it.telefono_movil || ''),
          csvEscapeField(''),
          csvEscapeField(it.correo_alternativo || ''),
          csvEscapeField(''),
          csvEscapeField('ANTOFAGASTA'),
          csvEscapeField('ANTOFAGASTA'),
          csvEscapeField('1240000'),
          csvEscapeField('CHILE')
        ].join(',')
      );
    }

    const suffix = licenciaFiltro === 'TODAS' ? 'TODAS' : licenciaFiltro.replace('O365_', '').replace('M365_', '');
    const fileName = `Import_M365_${sol.codigo_solicitud}_${suffix}.csv`;
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.send('\uFEFF' + lines.join('\r\n') + '\r\n');
  } catch (err) {
    console.error('[EXPORT M365 CSV ERROR]:', err);
    res.status(500).json({ error: 'Error exportando el CSV oficial para Microsoft 365.' });
  }
});

app.post('/api/solicitudes-salud/:id/completar-ti', requireAuth, requireSystemAdmin, requirePostgresForWrite, async (req, res) => {
  try {
    const solId = Number(req.params.id);
    const { observacion_ti } = req.body;
    const nowIso = new Date().toISOString();
    const retencion5AnosIso = new Date(Date.now() + 5 * 365 * 24 * 60 * 60 * 1000).toISOString();
    const pool = getPool();

    const check = await pool.query('SELECT * FROM solicitudes_cuentas_salud WHERE id = $1', [solId]);
    if (check.rowCount === 0) return res.status(404).json({ error: 'Solicitud no encontrada.' });
    const sol = check.rows[0];
    if (sol.estado !== 'APROBADA_SALUD') {
      return res.status(400).json({ error: 'Solo las solicitudes aprobadas por Dirección de Salud pueden marcarse como completadas por TI.' });
    }

    const tipoSol = sol.tipo_solicitud || 'CREACION';
    const itemsRes = await pool.query(
      `SELECT * FROM solicitudes_cuentas_items WHERE solicitud_id = $1 AND estado_item = 'APROBADO' ORDER BY id ASC`,
      [solId]
    );
    const aprobItems = itemsRes.rows;

    const obsDefault =
      tipoSol === 'LIBERACION'
        ? `Liberación ejecutada en M365 y registrada en el Repositorio de Cuentas Liberadas (${aprobItems.length} cuenta(s))`
        : tipoSol === 'TRASLADO'
        ? `Traslado de establecimiento ejecutado (${aprobItems.length} funcionario(s))`
        : 'Importación completada en Centro de Administración Microsoft 365';
    const obsFinal = String(observacion_ti || obsDefault).trim();

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE solicitudes_cuentas_salud
         SET estado = 'COMPLETADA', ejecutor_ti_id = $1, ejecutor_ti_nombre = $2, fecha_ejecucion_ti = $3, observacion_ti = $4, updated_at = $3
         WHERE id = $5`,
        [req.user.id, req.user.nombre_completo, nowIso, obsFinal, solId]
      );

      if (tipoSol === 'LIBERACION') {
        await client.query(
          `UPDATE solicitudes_cuentas_items SET estado_item = 'LIBERADO', updated_at = $1 WHERE solicitud_id = $2 AND estado_item = 'APROBADO'`,
          [nowIso, solId]
        );
        for (const it of aprobItems) {
          // 1. Guardar trazabilidad en Repositorio de Cuentas Liberadas (Retención 5 años)
          await client.query(
            `INSERT INTO repositorio_cuentas_liberadas
             (solicitud_id, codigo_solicitud, usuario_m365_id, m365_object_id, nombre_completo, email, cargo, establecimiento_id, establecimiento_nombre, licencia_liberada, motivo_liberacion, convertido_buzon_compartido, solicitante_nombre, aprobador_nombre, ejecutor_ti_nombre, fecha_liberacion, fecha_retencion_hasta, observacion_ti, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$16)`,
            [
              sol.id,
              sol.codigo_solicitud,
              it.usuario_m365_id || null,
              it.m365_object_id || '',
              it.nombre_completo,
              it.correo_sugerido,
              it.cargo || '',
              it.establecimiento_origen_id || sol.establecimiento_id || null,
              it.establecimiento_origen_nombre || sol.establecimiento_nombre || '',
              it.licencia_actual || '',
              it.motivo_solicitud || it.observacion || '',
              it.convertir_buzon_compartido !== false,
              sol.solicitante_nombre || '',
              sol.aprobador_nombre || '',
              req.user.nombre_completo || '',
              nowIso,
              retencion5AnosIso,
              obsFinal
            ]
          );
          // 2. Actualizar estado en usuarios_m365 y cerrar asignaciones activas en PostgreSQL
          if (it.usuario_m365_id) {
            await client.query(
              `UPDATE usuarios_m365 SET cuenta_bloqueada = TRUE, estado_cuenta = 'BAJA', updated_at = $1 WHERE id = $2`,
              [nowIso, it.usuario_m365_id]
            );
            await client.query(
              `UPDATE asignaciones_licencia SET estado = 'BAJA', fecha_baja = $1, motivo_baja = $2 WHERE usuario_id = $3 AND estado = 'ACTIVA'`,
              [nowIso, `Liberación aprobada (${sol.codigo_solicitud}): ${it.motivo_solicitud || ''}`, it.usuario_m365_id]
            );
            await client.query(
              `INSERT INTO movimientos_licencia
               (tipo_movimiento, usuario_id, usuario_email, usuario_nombre, dominio_nombre, licencia_nombre, establecimiento_nombre, motivo, ticket_referencia, ejecutado_por, fecha_movimiento)
               VALUES ('BAJA', $1, $2, $3, 'cmds-salud.cl', $4, $5, $6, $7, $8, $9)`,
              [
                it.usuario_m365_id,
                it.correo_sugerido,
                it.nombre_completo,
                it.licencia_actual || 'Licencia Salud',
                it.establecimiento_origen_nombre || sol.establecimiento_nombre || '',
                `Liberación de licencia — ${it.motivo_solicitud || ''}`,
                sol.codigo_solicitud,
                req.user.username,
                nowIso
              ]
            );
          }
        }
      } else if (tipoSol === 'TRASLADO') {
        await client.query(
          `UPDATE solicitudes_cuentas_items SET estado_item = 'TRASLADADO', updated_at = $1 WHERE solicitud_id = $2 AND estado_item = 'APROBADO'`,
          [nowIso, solId]
        );
        for (const it of aprobItems) {
          if (it.usuario_m365_id && it.establecimiento_destino_id) {
            await client.query(
              `UPDATE usuarios_m365 SET establecimiento_id = $1, departamento = $2, updated_at = $3 WHERE id = $4`,
              [it.establecimiento_destino_id, normalizeSaludTitle(it.establecimiento_destino_nombre), nowIso, it.usuario_m365_id]
            );
          }
        }
      } else {
        await client.query(
          `UPDATE solicitudes_cuentas_items SET estado_item = 'CREADO_M365', updated_at = $1 WHERE solicitud_id = $2 AND estado_item = 'APROBADO'`,
          [nowIso, solId]
        );
      }

      await client.query('COMMIT');
    } catch (txErr) {
      await client.query('ROLLBACK');
      throw txErr;
    } finally {
      client.release();
    }

    invalidateStateCache();

    const ip = String(req.headers['x-forwarded-for'] || req.ip || req.socket.remoteAddress || '127.0.0.1').split(',')[0].trim();
    await registrarAuditoria(
      req.user.username,
      `COMPLETAR_SOLICITUD_${tipoSol}_TI`,
      ip,
      true,
      `Solicitud ${sol.codigo_solicitud} (${tipoSol}) completada por TI (${aprobItems.length} cuenta(s))`
    );

    // Notificar por correo al Director + CC fija en Liberaciones y Traslados completados
    if (tipoSol === 'LIBERACION' || tipoSol === 'TRASLADO') {
      getNotifSaludConfig()
        .then(cfg => {
          const toDir = parseEmailList(sol.solicitante_email || sol.solicitante_username);
          const ccList = parseEmailList(cfg.correos_cc_credenciales);
          if (toDir.length === 0) return;
          const titulo = tipoSol === 'LIBERACION' ? 'Liberación de Licencias Completada' : 'Traslado de Establecimiento Completado';
          const listaHtml = aprobItems
            .map(it =>
              tipoSol === 'LIBERACION'
                ? `<li><strong>${it.nombre_completo}</strong> (${it.correo_sugerido}) — Licencia liberada: ${it.licencia_actual || 'N/A'}</li>`
                : `<li><strong>${it.nombre_completo}</strong> (${it.correo_sugerido}) — ${it.establecimiento_origen_nombre} &rarr; <strong>${it.establecimiento_destino_nombre}</strong> (conserva su licencia)</li>`
            )
            .join('');
          return sendGraphMailWithAttachment({
            toEmails: toDir,
            ccEmails: ccList,
            subject: `[CMDS Informática] ${titulo} — ${sol.codigo_solicitud}`,
            htmlBody: `<div style="font-family:Segoe UI,Arial,sans-serif;color:#1e293b;max-width:680px;line-height:1.5;">
              <div style="background:#059669;color:#fff;padding:16px 20px;border-radius:10px 10px 0 0;">
                <h2 style="margin:0;font-size:17px;">${titulo}</h2>
                <p style="margin:4px 0 0;font-size:12px;opacity:.95;">${sol.codigo_solicitud} — ${sol.establecimiento_nombre}</p>
              </div>
              <div style="border:1px solid #e2e8f0;border-top:none;padding:18px 20px;border-radius:0 0 10px 10px;">
                <p>Estimado/a Director/a${sol.solicitante_nombre ? ` <strong>${sol.solicitante_nombre}</strong>` : ''}:</p>
                <p>Informamos que el Departamento de Informática ha completado su solicitud <strong>${sol.codigo_solicitud}</strong>:</p>
                <ul style="background:#f8fafc;padding:12px 24px;border-radius:8px;border:1px solid #e2e8f0;font-size:13px;">${listaHtml}</ul>
                ${
                  tipoSol === 'LIBERACION'
                    ? '<p style="font-size:12px;color:#475569;">Las cuentas quedaron registradas en el <strong>Repositorio de Cuentas Liberadas</strong> del sistema.</p>'
                    : '<p style="font-size:12px;color:#475569;">Los funcionarios conservan exactamente su mismo correo <code>@cmds-salud.cl</code> y su licencia asignada en el nuevo establecimiento.</p>'
                }
              </div></div>`
          });
        })
        .catch(e => console.warn('[NOTIF COMPLETADA LIB/TRAS ERROR]:', e.message));
    }

    res.json({
      status: 'ok',
      message:
        tipoSol === 'LIBERACION'
          ? `Solicitud ${sol.codigo_solicitud} completada: ${aprobItems.length} cuenta(s) registradas en el Repositorio de Cuentas Liberadas y Director notificado.`
          : tipoSol === 'TRASLADO'
          ? `Traslado ${sol.codigo_solicitud} completado: ${aprobItems.length} funcionario(s) actualizados al nuevo establecimiento en PostgreSQL y Director notificado.`
          : 'Solicitud marcada como COMPLETADA. Las nuevas cuentas aparecerán automáticamente en la próxima sincronización con Microsoft 365.'
    });
  } catch (err) {
    console.error('[COMPLETAR SOLICITUD SALUD TI ERROR]:', err);
    res.status(500).json({ error: 'Error al marcar la solicitud como completada.' });
  }
});

// Procesar 1 o múltiples CSVs de resultados descargados de Microsoft 365 (ej. E3 + E1 + Basic), unirlos en 1 solo Excel corporativo y enviar por correo al Director
app.post('/api/solicitudes-salud/:id/procesar-resultados-m365', requireAuth, requireSystemAdmin, upload.array('archivos', 10), async (req, res) => {
  try {
    const solId = Number(req.params.id);
    const files = Array.isArray(req.files) ? req.files : req.file ? [req.file] : [];
    if (files.length === 0) {
      return res.status(400).json({ error: 'Debe adjuntar al menos un archivo CSV de resultados descargado desde Microsoft 365.' });
    }

    const enviarCorreo = String(req.body.enviar_correo || 'false').toLowerCase() === 'true';
    const marcarCompletada = String(req.body.marcar_completada || 'true').toLowerCase() === 'true';
    const destinatarioInput = String(req.body.destinatario || '').trim();
    const ccInput = String(req.body.cc || '').trim();
    const remitente = process.env.M365_SENDER_EMAIL || 'informatica@cmds.cl';

    const pool = getPool();
    let sol = null;
    let solItems = [];
    if (isPgAvailable() && pool) {
      const solRes = await pool.query('SELECT * FROM solicitudes_cuentas_salud WHERE id = $1', [solId]);
      if (solRes.rowCount === 0) return res.status(404).json({ error: 'Solicitud no encontrada.' });
      sol = solRes.rows[0];
      const itRes = await pool.query('SELECT * FROM solicitudes_cuentas_items WHERE solicitud_id = $1 ORDER BY id ASC', [solId]);
      solItems = itRes.rows;
    } else {
      const store = readLocalStore();
      sol = (store.solicitudes_cuentas_salud || []).find(s => s.id === solId);
      if (!sol) return res.status(404).json({ error: 'Solicitud no encontrada.' });
      solItems = (store.solicitudes_cuentas_items || []).filter(i => i.solicitud_id === solId);
    }

    const itemByEmail = new Map(
      solItems.map(it => [String(it.correo_sugerido || '').trim().toLowerCase(), it])
    );

    const LIC_NAMES = {
      O365_E3: 'Office 365 E3',
      O365_E1: 'Office 365 E1',
      M365_BUSINESS_BASIC: 'M365 Business Basic',
      M365_BUS_BASIC: 'M365 Business Basic'
    };

    const parseDelimitedCsvBuffer = (buf) => {
      let text = '';
      if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
        text = buf.slice(3).toString('utf8');
      } else {
        const asUtf8 = buf.toString('utf8');
        text = asUtf8.includes('\uFFFD') ? buf.toString('latin1') : asUtf8;
      }
      const firstNewline = text.indexOf('\n');
      const headerLine = (firstNewline >= 0 ? text.slice(0, firstNewline) : text).replace(/\r/g, '');
      const semiCount = (headerLine.match(/;/g) || []).length;
      const commaCount = (headerLine.match(/,/g) || []).length;
      const delim = semiCount > commaCount ? ';' : ',';

      const rows = [];
      let row = [];
      let field = '';
      let inQuotes = false;
      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (inQuotes) {
          if (ch === '"') {
            if (text[i + 1] === '"') {
              field += '"';
              i++;
            } else {
              inQuotes = false;
            }
          } else {
            field += ch;
          }
        } else if (ch === '"') {
          inQuotes = true;
        } else if (ch === delim) {
          row.push(field);
          field = '';
        } else if (ch === '\r') {
          // ignore
        } else if (ch === '\n') {
          row.push(field);
          if (row.some(c => c.trim() !== '')) rows.push(row);
          row = [];
          field = '';
        } else {
          field += ch;
        }
      }
      if (field.length > 0 || row.length > 0) {
        row.push(field);
        if (row.some(c => c.trim() !== '')) rows.push(row);
      }
      if (rows.length < 2) return [];
      const parseSingleLine = (lineStr, d) => {
        const out = [];
        let f = '';
        let inQ = false;
        for (let i = 0; i < lineStr.length; i++) {
          const ch = lineStr[i];
          if (inQ) {
            if (ch === '"') {
              if (lineStr[i + 1] === '"') {
                f += '"';
                i++;
              } else {
                inQ = false;
              }
            } else {
              f += ch;
            }
          } else if (ch === '"') {
            inQ = true;
          } else if (ch === d) {
            out.push(f);
            f = '';
          } else {
            f += ch;
          }
        }
        out.push(f);
        return out;
      };

      const headers = rows[0].map(h => String(h || '').replace(/^\uFEFF/, '').trim());
      return rows.slice(1).map(rawCols => {
        let cols = rawCols;
        // Si Excel en español envolvió toda la fila en comillas externas ("A,B,C,""D"""), re-parsear la columna 0
        if (cols.length >= 1 && (!cols[1] || cols[1].trim() === '') && cols[0] && cols[0].includes(delim)) {
          cols = parseSingleLine(cols[0], delim);
        }
        const obj = {};
        headers.forEach((h, idx) => {
          if (h) obj[h] = cols[idx] !== undefined ? String(cols[idx]).trim() : '';
        });
        return obj;
      });
    };

    const pickCol = (row, exactCandidates, partialCandidates = []) => {
      const lowerMap = {};
      for (const [k, v] of Object.entries(row)) {
        const normKey = String(k).replace(/^\uFEFF/, '').trim().toLowerCase();
        lowerMap[normKey] = v;
      }
      for (const c of exactCandidates) {
        const val = lowerMap[c.toLowerCase()];
        if (val !== undefined && val !== null && String(val).trim() !== '') {
          return String(val).trim();
        }
      }
      for (const [k, v] of Object.entries(lowerMap)) {
        if (v === undefined || v === null || String(v).trim() === '') continue;
        for (const c of partialCandidates) {
          if (k.includes(c.toLowerCase())) return String(v).trim();
        }
      }
      return '';
    };

    const credenciales = [];
    const seenEmails = new Set();
    const detectedHeaders = [];

    for (const file of files) {
      const isExcelBin = /\.(xlsx|xls)$/i.test(file.originalname || '');
      let rawRows = [];
      if (isExcelBin) {
        const wbIn = XLSX.read(file.buffer, { type: 'buffer' });
        rawRows = XLSX.utils.sheet_to_json(wbIn.Sheets[wbIn.SheetNames[0]], { defval: '' });
      } else {
        rawRows = parseDelimitedCsvBuffer(file.buffer);
      }
      if (rawRows.length > 0) {
        detectedHeaders.push(`${file.originalname}: [${Object.keys(rawRows[0]).join(', ')}]`);
      }

      for (const r of rawRows) {
        const correo = pickCol(
          r,
          ['nombre de usuario', 'user principal name', 'username', 'user name', 'correo_institucional_m365', 'correo electrónico', 'correo electronico', 'correo', 'email', 'upn'],
          ['usuario', 'principal name', 'correo', 'email']
        ).toLowerCase();
        const password = pickCol(
          r,
          ['contraseña', 'contrasena', 'contrasena_temporal', 'password', 'temporary password', 'contraseña temporal', 'clave'],
          ['contrase', 'contrasena', 'password', 'clave']
        );
        const displayName = pickCol(
          r,
          ['nombre para mostrar', 'display name', 'nombre completo', 'nombre_completo'],
          ['para mostrar', 'display name', 'nombre_completo']
        );
        const licM365 = pickCol(
          r,
          ['licencias', 'licenses', 'licencia', 'license', 'licencia_asignada'],
          ['licenc']
        );
        if (!correo && !displayName) continue;
        if (correo && seenEmails.has(correo)) continue;
        if (correo) seenEmails.add(correo);

        const matched = itemByEmail.get(correo);
        const licCode = matched ? matched.licencia_aprobada || '' : '';
        credenciales.push({
          Nombre_Completo: displayName || (matched ? matched.nombre_completo : ''),
          Correo_Institucional_M365: correo,
          Contrasena_Temporal: password || '(Revisar en resultado Microsoft 365)',
          Licencia_Asignada: licM365 || LIC_NAMES[licCode] || '',
          Cargo: matched ? matched.cargo || '' : '',
          Establecimiento: sol.establecimiento_nombre || '',
          Primer_Acceso: 'Cambio de contraseña obligatorio al iniciar sesión en outlook.office.com'
        });
      }
    }

    if (!credenciales.length) {
      return res.status(400).json({
        error: `No se reconocieron columnas de Nombre de usuario / Contraseña en los archivos subidos. Columnas detectadas: ${detectedHeaders.join(' | ') || '(vacío)'}`
      });
    }

    // Generar Excel Corporativo CMDS unificado (2 hojas: CREDENCIALES_M365 + INSTRUCCIONES_ACCESO)
    const wbOut = XLSX.utils.book_new();
    const wsCred = XLSX.utils.json_to_sheet(credenciales);
    wsCred['!cols'] = [{ wch: 32 }, { wch: 34 }, { wch: 24 }, { wch: 22 }, { wch: 26 }, { wch: 28 }, { wch: 48 }];
    XLSX.utils.book_append_sheet(wbOut, wsCred, 'CREDENCIALES_M365');

    const wsInst = XLSX.utils.json_to_sheet([
      { Instrucciones_Primer_Ingreso: '1. Ingrese a https://outlook.office.com o https://www.office.com desde su navegador.' },
      { Instrucciones_Primer_Ingreso: '2. Escriba su Correo Institucional (@cmds-salud.cl) y la Contraseña Temporal indicada en la hoja CREDENCIALES_M365.' },
      { Instrucciones_Primer_Ingreso: '3. Microsoft 365 solicitará crear una nueva contraseña personal y segura al primer inicio de sesión.' },
      { Instrucciones_Primer_Ingreso: '4. Ante cualquier inconveniente, contactar al Departamento de Informática CMDS (informatica@cmds.cl).' }
    ]);
    wsInst['!cols'] = [{ wch: 100 }];
    XLSX.utils.book_append_sheet(wbOut, wsInst, 'INSTRUCCIONES_ACCESO');

    const excelBuf = XLSX.write(wbOut, { type: 'buffer', bookType: 'xlsx' });
    const excelFilename = `Credenciales_${sol.codigo_solicitud}_${String(sol.establecimiento_nombre || 'SALUD').replace(/[^a-zA-Z0-9_-]/g, '_')}.xlsx`;

    let mailInfo = null;
    if (enviarCorreo) {
      const toList = (destinatarioInput || sol.solicitante_email || '')
        .split(/[;,]/)
        .map(s => s.trim())
        .filter(Boolean);
      const ccList = ccInput
        .split(/[;,]/)
        .map(s => s.trim())
        .filter(Boolean);

      if (toList.length === 0) {
        return res.status(400).json({ error: 'Debe ingresar un correo de destinatario (Director) para enviar las credenciales.' });
      }

      const subject = `[CMDS Informática] Cuentas Microsoft 365 Creadas — ${sol.establecimiento_nombre} (${sol.codigo_solicitud})`;
      const htmlBody = `
        <div style="font-family: Segoe UI, Arial, sans-serif; color: #1e293b; max-width: 680px; line-height: 1.5;">
          <div style="background: #016098; color: #ffffff; padding: 18px 22px; border-radius: 10px 10px 0 0;">
            <h2 style="margin: 0; font-size: 18px;">Corporación Municipal de Desarrollo Social de Antofagasta</h2>
            <p style="margin: 4px 0 0; font-size: 12px; opacity: 0.9;">Departamento de Informática — Entrega de Credenciales Microsoft 365</p>
          </div>
          <div style="border: 1px solid #e2e8f0; border-top: none; padding: 20px 22px; border-radius: 0 0 10px 10px;">
            <p>Estimado/a Director/a${sol.solicitante_nombre ? ` <strong>${sol.solicitante_nombre}</strong>` : ''}:</p>
            <p>Informamos que se han creado exitosamente <strong>${credenciales.length} cuenta(s) institucional(es) Microsoft 365</strong> correspondientes a la solicitud <strong>${sol.codigo_solicitud}</strong> del establecimiento <strong>${sol.establecimiento_nombre}</strong>.</p>
            <p>Se adjunta el archivo Excel <strong>${excelFilename}</strong> con el detalle de los correos asignados (<code>@cmds-salud.cl</code>) y sus contraseñas temporales de primer acceso.</p>
            <div style="background: #f8fafc; border-left: 4px solid #39BABD; padding: 12px 14px; margin: 16px 0; font-size: 13px;">
              <strong>Indicaciones para los funcionarios:</strong><br/>
              1. Ingresar a <a href="https://outlook.office.com">outlook.office.com</a> con su correo <code>@cmds-salud.cl</code> y la contraseña temporal.<br/>
              2. El sistema solicitará cambiar la contraseña obligatoriamente en el primer inicio de sesión.<br/>
              3. Se recomienda mantener la confidencialidad de este archivo al entregar cada credencial.
            </div>
            <p style="font-size: 12px; color: #64748b; margin-top: 20px;">
              Atentamente,<br/>
              <strong>Departamento de Informática — CMDS Antofagasta</strong><br/>
              <em>Enviado automáticamente desde el Sistema de Control de Licencias Microsoft 365 (${remitente})</em>
            </p>
          </div>
        </div>
      `;

      mailInfo = await sendGraphMailWithAttachment({
        fromEmail: remitente,
        toEmails: toList,
        ccEmails: ccList,
        subject,
        htmlBody,
        attachmentName: excelFilename,
        attachmentBuffer: excelBuf
      });
    }

    // Marcar solicitud como COMPLETADA si corresponde
    if (marcarCompletada && sol.estado === 'APROBADA_SALUD') {
      const nowIso = new Date().toISOString();
      const obsFinal = enviarCorreo
        ? `Cuentas creadas en M365 y credenciales enviadas por correo a ${mailInfo.to.join(', ')} (${credenciales.length} cuentas)`
        : `Excel de credenciales generado (${credenciales.length} cuentas)`;
      if (isPgAvailable() && pool) {
        await pool.query(
          `UPDATE solicitudes_cuentas_salud
           SET estado = 'COMPLETADA', ejecutor_ti_id = $1, ejecutor_ti_nombre = $2, fecha_ejecucion_ti = $3, observacion_ti = $4, updated_at = $3
           WHERE id = $5`,
          [req.user.id, req.user.nombre_completo, nowIso, obsFinal, solId]
        );
        await pool.query(
          `UPDATE solicitudes_cuentas_items SET estado_item = 'CREADO_M365', updated_at = $1 WHERE solicitud_id = $2 AND estado_item = 'APROBADO'`,
          [nowIso, solId]
        );
      }
    }

    const ip = String(req.headers['x-forwarded-for'] || req.ip || req.socket.remoteAddress || '127.0.0.1').split(',')[0].trim();
    await registrarAuditoria(
      req.user.username,
      enviarCorreo ? 'ENVIAR_CREDENCIALES_SALUD_M365' : 'GENERAR_EXCEL_CREDENCIALES_SALUD',
      ip,
      true,
      `Solicitud ${sol.codigo_solicitud}: ${credenciales.length} cuenta(s)${mailInfo ? ` enviadas a ${mailInfo.to.join(', ')}` : ''}`
    );

    res.json({
      status: 'ok',
      total_cuentas: credenciales.length,
      correo_enviado: Boolean(mailInfo),
      mail_info: mailInfo,
      excel_filename: excelFilename,
      excel_base64: excelBuf.toString('base64'),
      message: mailInfo
        ? `Correo enviado exitosamente desde ${mailInfo.from} a ${mailInfo.to.join(', ')} con ${credenciales.length} credencial(es) adjuntas y solicitud completada.`
        : `Excel de credenciales generado con ${credenciales.length} cuenta(s) listo para descargar.`
    });
  } catch (err) {
    console.error('[PROCESAR RESULTADOS M365 ERROR]:', err);
    res.status(500).json({ error: err.message || 'Error procesando resultados de Microsoft 365.' });
  }
});

// ============================================================================
// SERVIR FRONTEND COMPILADO EN PRODUCCIÓN
// ============================================================================
const publicDir = path.join(__dirname, 'public');
if (fs.existsSync(publicDir)) {
  app.use(
    express.static(publicDir, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('index.html')) {
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
          res.setHeader('Pragma', 'no-cache');
          res.setHeader('Expires', '0');
        }
      }
    })
  );
  app.get('/{*splat}', (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.sendFile('index.html', { root: publicDir });
  });
}

// Iniciar BD y levantar servidor
initDatabase().then(() => {
  startAutoSyncScheduler();
  app.listen(PORT, () => {
    console.log(`====================================================================`);
    console.log(`  CMDS — Sistema de Control de Licencias Microsoft 365`);
    console.log(`  Servidor activo en: http://localhost:${PORT}`);
    console.log(`====================================================================`);
  });
});
