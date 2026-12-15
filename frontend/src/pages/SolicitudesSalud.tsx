import React, { useEffect, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import {
  UserPlus,
  FileSpreadsheet,
  Upload,
  Download,
  CheckCircle2,
  XCircle,
  Clock,
  Plus,
  Trash2,
  Eye,
  X,
  RefreshCw,
  AlertTriangle,
  Building2,
  Send,
  ShieldCheck,
  Bell,
  Printer,
  Edit3,
  UserMinus,
  ArrowRightLeft,
  Archive,
  Terminal,
  Search
} from 'lucide-react';
import { api, UserSession } from '../api';

interface ItemDraft {
  rut: string;
  nombres: string;
  apellidos: string;
  cargo: string;
  licencia_solicitada: string;
  correo_sugerido: string;
  telefono_oficina: string;
  telefono_movil: string;
  correo_alternativo: string;
  observacion: string;
}

const EMPTY_ITEM: ItemDraft = {
  rut: '',
  nombres: '',
  apellidos: '',
  cargo: '',
  licencia_solicitada: 'O365_E3',
  correo_sugerido: '',
  telefono_oficina: '',
  telefono_movil: '',
  correo_alternativo: '',
  observacion: ''
};

const LIC_LABELS: Record<string, string> = {
  O365_E3: 'Office 365 E3',
  O365_E1: 'Office 365 E1',
  M365_BUSINESS_BASIC: 'M365 Business Basic'
};

const CARGOS_SALUD_OFICIALES = [
  'Administrativo',
  'Asistente Social',
  'Auxiliar de Servicio',
  'Cirujano Dentista',
  'Conductor',
  'Director',
  'Educadora de Párvulos',
  'Enfermera',
  'Enfermero',
  'Fonoaudióloga',
  'Fonoaudiólogo',
  'Informático',
  'Kinesióloga',
  'Kinesiólogo',
  'Matrona',
  'Matrón',
  'Médico',
  'Nutricionista',
  'Odontóloga',
  'Odontólogo',
  'Podólogo',
  'Psicóloga',
  'Psicólogo',
  'Químico Farmacéutico',
  'Radiooperador',
  'Secretaria',
  'TENS',
  'TONS',
  'Tecnólogo Médico',
  'Terapeuta Ocupacional',
  'Trabajadora Social'
];

const MOTIVOS_LIBERACION = [
  'Renuncia voluntaria',
  'Término de contrato / reemplazo',
  'Desvinculación',
  'Jubilación',
  'Licencia médica prolongada',
  'Cambio de funciones (sin correo)',
  'Otro motivo'
];

export default function SolicitudesSalud() {
  const { user } = useOutletContext<{ user: UserSession }>();
  const [activeTab, setActiveTab] = useState<'BANDEJA' | 'NUEVA' | 'REPOSITORIO'>(
    user?.rol_acceso === 'SOLICITANTE_SALUD' ? 'NUEVA' : 'BANDEJA'
  );
  const [tipoNuevaSol, setTipoNuevaSol] = useState<'CREACION' | 'LIBERACION' | 'TRASLADO'>('CREACION');

  const [solicitudes, setSolicitudes] = useState<any[]>([]);
  const [establecimientosSalud, setEstablecimientosSalud] = useState<any[]>([]);
  const [establecimientoAsignado, setEstablecimientoAsignado] = useState<any | null>(null);
  const [resumenEstablecimiento, setResumenEstablecimiento] = useState<any | null>(null);
  const [disponibilidadSalud, setDisponibilidadSalud] = useState<any | null>(null);
  const [dbConnected, setDbConnected] = useState<boolean>(true);
  const [permisos, setPermisos] = useState({
    puede_crear: false,
    puede_aprobar: false,
    puede_exportar_ti: false
  });
  const [loading, setLoading] = useState(true);
  const [filtroEstado, setFiltroEstado] = useState<string>('');
  const [filtroTipo, setFiltroTipo] = useState<string>('');
  const [busqueda, setBusqueda] = useState<string>('');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Estado formulario Liberación / Traslado (buscador de funcionarios activos)
  const [searchFuncQ, setSearchFuncQ] = useState('');
  const [searchFuncResults, setSearchFuncResults] = useState<any[]>([]);
  const [searchFuncLoading, setSearchFuncLoading] = useState(false);
  const [itemsLiberacion, setItemsLiberacion] = useState<any[]>([]);
  const [modoTraslado, setModoTraslado] = useState<'SALIDA' | 'RECEPCION' | 'TODOS'>(
    user?.rol_acceso === 'SOLICITANTE_SALUD' ? 'SALIDA' : 'TODOS'
  );
  const [ejecucionDirectaTraslado, setEjecucionDirectaTraslado] = useState(false);
  const [itemsTraslado, setItemsTraslado] = useState<any[]>([]);

  // Estado Pestaña Repositorio Cuentas Liberadas (Retención 5 Años)
  const [repoLiberadas, setRepoLiberadas] = useState<any[]>([]);
  const [repoLoading, setRepoLoading] = useState(false);
  const [repoSearch, setRepoSearch] = useState('');

  // Estado formulario Nueva Solicitud
  const [estSeleccionado, setEstSeleccionado] = useState<string>(
    user?.establecimiento_id ? String(user.establecimiento_id) : ''
  );
  const [obsSolicitante, setObsSolicitante] = useState('');
  const [itemsDraft, setItemsDraft] = useState<ItemDraft[]>([{ ...EMPTY_ITEM }]);
  const [parsingExcel, setParsingExcel] = useState(false);
  const [parseWarnings, setParseWarnings] = useState<string[]>([]);
  const [excelStatus, setExcelStatus] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Modal Detalle / Revisión / Exportación TI
  const [selectedSol, setSelectedSol] = useState<any | null>(null);
  const [revItems, setRevItems] = useState<Record<number, { estado_item: string; licencia_aprobada: string; correo_sugerido: string }>>({});
  const [obsAprobacion, setObsAprobacion] = useState('');
  const [obsTi, setObsTi] = useState('');
  const [processingAction, setProcessingAction] = useState(false);

  // Estado Paso Final TI: Subir 1 o múltiples CSVs de Resultados M365 y Enviar Correo Automático al Director
  const [archivosResultadosM365, setArchivosResultadosM365] = useState<File[]>([]);
  const [destinatarioCorreo, setDestinatarioCorreo] = useState('');
  const [ccCorreo, setCcCorreo] = useState('');
  const [ccCredencialesDefault, setCcCredencialesDefault] = useState('');
  const [sendingResults, setSendingResults] = useState(false);
  const [modalFeedback, setModalFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Modal Configuración de Notificaciones Automáticas por Correo (solo TI / ADMIN_SISTEMA)
  const [showNotifModal, setShowNotifModal] = useState(false);
  const [notifConfig, setNotifConfig] = useState({
    correos_aprobadores_salud: '',
    correos_ti: '',
    correos_cc_credenciales: '',
    notificar_nueva_solicitud: true,
    notificar_resolucion_salud: true
  });
  const [savingNotif, setSavingNotif] = useState(false);

  // Modal Nómina de Funcionarios del Establecimiento (para Directores de CESFAM)
  const [showNominaEstModal, setShowNominaEstModal] = useState(false);
  const [nominaEstFiltro, setNominaEstFiltro] = useState<string>('ACTIVOS');
  const [nominaEstUsers, setNominaEstUsers] = useState<any[]>([]);
  const [nominaEstLoading, setNominaEstLoading] = useState(false);
  const [nominaEstSearch, setNominaEstSearch] = useState('');
  const [editingCargoId, setEditingCargoId] = useState<number | null>(null);
  const [editingCargoVal, setEditingCargoVal] = useState('');
  const [editingCargoCustom, setEditingCargoCustom] = useState(false);
  const [savingCargoId, setSavingCargoId] = useState<number | null>(null);
  const [mostrarTodosCargos, setMostrarTodosCargos] = useState(false);

  const showToast = (type: 'ok' | 'err', text: string) => {
    setFeedback({ type, text });
    setTimeout(() => setFeedback(null), 7000);
  };

  const cargarSolicitudes = async () => {
    setLoading(true);
    try {
      const res = await api.get('/solicitudes-salud');
      setSolicitudes(res.data.solicitudes || []);
      setEstablecimientosSalud(res.data.establecimientos_salud || []);
      if (res.data.establecimiento_asignado) {
        setEstablecimientoAsignado(res.data.establecimiento_asignado);
        setEstSeleccionado(String(res.data.establecimiento_asignado.id));
      } else if (user?.establecimiento_id && !estSeleccionado) {
        setEstSeleccionado(String(user.establecimiento_id));
      }
      if (res.data.resumen_establecimiento) {
        setResumenEstablecimiento(res.data.resumen_establecimiento);
      }
      if (res.data.disponibilidad_salud) setDisponibilidadSalud(res.data.disponibilidad_salud);
      if (typeof res.data.cc_credenciales_default === 'string') {
        setCcCredencialesDefault(res.data.cc_credenciales_default);
      }
      if (typeof res.data.db_connected === 'boolean') {
        setDbConnected(res.data.db_connected);
      }
      if (res.data.permisos) setPermisos(res.data.permisos);
    } catch (err: any) {
      showToast('err', err.response?.data?.error || 'Error cargando solicitudes de Salud.');
    } finally {
      setLoading(false);
    }
  };

  const cargarRepositorioLiberadas = async () => {
    setRepoLoading(true);
    try {
      const res = await api.get('/solicitudes-salud/repositorio-liberadas');
      setRepoLiberadas(res.data.registros || []);
    } catch (err: any) {
      showToast('err', err.response?.data?.error || 'Error cargando el repositorio de cuentas liberadas.');
    } finally {
      setRepoLoading(false);
    }
  };

  useEffect(() => {
    cargarSolicitudes();
    cargarRepositorioLiberadas();
  }, []);

  const buscarFuncionariosSalud = async (q: string, modo: 'PROPIO' | 'OTROS' | 'TODOS') => {
    setSearchFuncLoading(true);
    try {
      const res = await api.get('/solicitudes-salud/buscar-funcionarios', {
        params: { q, modo }
      });
      setSearchFuncResults(res.data.funcionarios || []);
    } catch {
      setSearchFuncResults([]);
    } finally {
      setSearchFuncLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab !== 'NUEVA' || tipoNuevaSol === 'CREACION') return;
    const modoApi: 'PROPIO' | 'OTROS' | 'TODOS' =
      tipoNuevaSol === 'LIBERACION'
        ? user?.rol_acceso === 'SOLICITANTE_SALUD'
          ? 'PROPIO'
          : 'TODOS'
        : modoTraslado === 'SALIDA'
        ? 'PROPIO'
        : modoTraslado === 'RECEPCION'
        ? 'OTROS'
        : 'TODOS';
    const timer = setTimeout(() => {
      buscarFuncionariosSalud(searchFuncQ, modoApi);
    }, 220);
    return () => clearTimeout(timer);
  }, [activeTab, tipoNuevaSol, modoTraslado, searchFuncQ]);

  const agregarALiberacion = (func: any) => {
    if (itemsLiberacion.some((x) => x.usuario_m365_id === func.id)) return;
    setItemsLiberacion((prev) => [
      ...prev,
      {
        usuario_m365_id: func.id,
        nombre_completo: func.nombre_completo,
        email: func.email,
        cargo: func.cargo || '',
        licencia_actual: func.licencia_actual || 'Sin licencia activa',
        establecimiento_nombre: func.establecimiento_nombre || '',
        motivo_solicitud: 'Término de contrato / reemplazo',
        convertir_buzon_compartido: true
      }
    ]);
  };

  const agregarATraslado = (func: any) => {
    if (itemsTraslado.some((x) => x.usuario_m365_id === func.id)) return;
    const defaultDestino =
      modoTraslado === 'RECEPCION' && (establecimientoAsignado?.id || estSeleccionado)
        ? String(establecimientoAsignado?.id || estSeleccionado)
        : '';
    setItemsTraslado((prev) => [
      ...prev,
      {
        usuario_m365_id: func.id,
        nombre_completo: func.nombre_completo,
        email: func.email,
        cargo: func.cargo || '',
        licencia_actual: func.licencia_actual || 'Sin licencia activa',
        establecimiento_origen_id: func.establecimiento_id || null,
        establecimiento_origen_nombre: func.establecimiento_nombre || 'Sin Establecimiento',
        establecimiento_destino_id: defaultDestino,
        motivo_solicitud: 'Traslado de funcionario manteniendo cuenta y licencia'
      }
    ]);
  };

  const handleEnviarLiberacion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!estSeleccionado && user?.rol_acceso !== 'SOLICITANTE_SALUD') {
      showToast('err', 'Debe seleccionar el establecimiento de Salud.');
      return;
    }
    if (itemsLiberacion.length === 0) {
      showToast('err', 'Debe agregar al menos un funcionario para liberar su licencia.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.post('/solicitudes-salud/liberacion', {
        establecimiento_id: estSeleccionado ? Number(estSeleccionado) : undefined,
        observacion_solicitante: obsSolicitante,
        items: itemsLiberacion.map((it) => ({
          usuario_m365_id: it.usuario_m365_id,
          motivo_solicitud: it.motivo_solicitud,
          convertir_buzon_compartido: it.convertir_buzon_compartido
        }))
      });
      showToast('ok', res.data.message);
      setItemsLiberacion([]);
      setObsSolicitante('');
      setSearchFuncQ('');
      setActiveTab('BANDEJA');
      await cargarSolicitudes();
    } catch (err: any) {
      showToast('err', err.response?.data?.error || 'Error enviando solicitud de liberación.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleEnviarTraslado = async (e: React.FormEvent) => {
    e.preventDefault();
    if (itemsTraslado.length === 0) {
      showToast('err', 'Debe agregar al menos un funcionario para trasladar.');
      return;
    }
    const sinDestino = itemsTraslado.find((it) => !it.establecimiento_destino_id);
    if (sinDestino) {
      showToast('err', `Debe seleccionar el establecimiento de destino para ${sinDestino.nombre_completo}.`);
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.post('/solicitudes-salud/traslado', {
        observacion_solicitante: obsSolicitante,
        ejecucion_directa: user?.rol_acceso === 'ADMIN_SISTEMA' && ejecucionDirectaTraslado,
        items: itemsTraslado.map((it) => ({
          usuario_m365_id: it.usuario_m365_id,
          establecimiento_destino_id: Number(it.establecimiento_destino_id),
          motivo_solicitud: it.motivo_solicitud
        }))
      });
      showToast('ok', res.data.message);
      setItemsTraslado([]);
      setObsSolicitante('');
      setSearchFuncQ('');
      setEjecucionDirectaTraslado(false);
      setActiveTab('BANDEJA');
      await cargarSolicitudes();
    } catch (err: any) {
      showToast('err', err.response?.data?.error || 'Error enviando solicitud de traslado.');
    } finally {
      setSubmitting(false);
    }
  };

  const descargarScriptPs1 = async (sol: any) => {
    try {
      const res = await api.get(`/solicitudes-salud/${sol.id}/export-ps1`, {
        responseType: 'blob'
      });
      const tipo = String(sol.tipo_solicitud || 'CREACION').toUpperCase();
      const fname =
        tipo === 'LIBERACION'
          ? `Liberar_Licencias_${sol.codigo_solicitud}.ps1`
          : `Trasladar_Establecimiento_${sol.codigo_solicitud}.ps1`;
      const url = window.URL.createObjectURL(new Blob([res.data], { type: 'text/plain;charset=utf-8;' }));
      const a = document.createElement('a');
      a.href = url;
      a.setAttribute('download', fname);
      document.body.appendChild(a);
      a.click();
      a.remove();
      showToast('ok', `Script PowerShell "${fname}" descargado.`);
    } catch (err: any) {
      showToast('err', err.response?.data?.error || 'Error descargando script PowerShell.');
    }
  };

  const exportarRepositorioExcel = async () => {
    try {
      const res = await api.get('/solicitudes-salud/repositorio-liberadas/export-excel', {
        responseType: 'blob'
      });
      const url = window.URL.createObjectURL(new Blob([res.data]));
      const a = document.createElement('a');
      a.href = url;
      a.setAttribute('download', 'Repositorio_Cuentas_Liberadas_Salud_CMDS.xlsx');
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch {
      showToast('err', 'Error exportando el repositorio a Excel.');
    }
  };

  const imprimirRepositorioPdf = (lista: any[]) => {
    const win = window.open('', '_blank', 'width=1100,height=780');
    if (!win) return;
    const rowsHtml = lista
      .map(
        (r, idx) => `
      <tr>
        <td>${idx + 1}</td>
        <td style="font-family:monospace">${r.codigo_solicitud || ''}</td>
        <td>${r.establecimiento_nombre || ''}</td>
        <td><strong>${r.nombre_completo || ''}</strong></td>
        <td style="font-family:monospace">${r.email || ''}</td>
        <td>${r.licencia_liberada || '-'}</td>
        <td>${r.motivo_liberacion || '-'}</td>
        <td>${r.convertido_buzon_compartido ? 'Sí (5A)' : 'No'}</td>
        <td>${r.fecha_liberacion ? new Date(r.fecha_liberacion).toLocaleDateString('es-CL') : '-'}</td>
        <td><strong>${r.fecha_retencion_hasta ? new Date(r.fecha_retencion_hasta).toLocaleDateString('es-CL') : '-'}</strong></td>
      </tr>`
      )
      .join('');
    win.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Repositorio Cuentas Liberadas (5 Años)</title>
      <style>
        body { font-family: Segoe UI, Arial, sans-serif; color: #1e293b; padding: 24px; }
        h1 { color: #b45309; font-size: 18px; margin: 0 0 4px; }
        p { color: #64748b; font-size: 12px; margin: 0 0 16px; }
        table { width: 100%; border-collapse: collapse; font-size: 10.5px; }
        th { background: #b45309; color: #fff; text-align: left; padding: 7px 6px; }
        td { border-bottom: 1px solid #e2e8f0; padding: 6px; }
        tr:nth-child(even) td { background: #fffbeb; }
      </style></head><body>
      <h1>Repositorio de Cuentas Liberadas — Retención Obligatoria 5 Años (Salud CMDS)</h1>
      <p>Total de cuentas en resguardo: <strong>${lista.length}</strong> · Generado: ${new Date().toLocaleString('es-CL')}</p>
      <table><thead><tr><th>#</th><th>Solicitud</th><th>Establecimiento</th><th>Funcionario</th><th>Correo M365</th><th>Licencia Liberada</th><th>Motivo</th><th>Buzón Comp.</th><th>Liberada</th><th>Retención Hasta</th></tr></thead><tbody>${rowsHtml}</tbody></table>
      <script>window.onload = function(){ window.print(); };</script>
      </body></html>`);
    win.document.close();
  };

  const getTipoBadge = (tipoRaw?: string) => {
    const tipo = String(tipoRaw || 'CREACION').toUpperCase();
    if (tipo === 'LIBERACION') {
      return {
        label: 'Liberación (5A)',
        cls: 'bg-amber-100 text-amber-900 border-amber-300',
        headerBg: 'bg-amber-700'
      };
    }
    if (tipo === 'TRASLADO') {
      return {
        label: 'Traslado CESFAM',
        cls: 'bg-violet-100 text-violet-900 border-violet-300',
        headerBg: 'bg-violet-700'
      };
    }
    return {
      label: 'Creación Cuenta',
      cls: 'bg-teal-100 text-teal-900 border-teal-300',
      headerBg: 'bg-[#016098]'
    };
  };

  const descargarPlantilla = async () => {
    try {
      const res = await api.get('/solicitudes-salud/plantilla-excel', { responseType: 'blob' });
      const url = window.URL.createObjectURL(new Blob([res.data]));
      const a = document.createElement('a');
      a.href = url;
      a.setAttribute('download', 'Plantilla_Solicitud_Cuentas_Salud_CMDS.xlsx');
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch {
      showToast('err', 'Error descargando la plantilla Excel.');
    }
  };

  const handleSubirExcel = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setParsingExcel(true);
    setParseWarnings([]);
    setExcelStatus(null);
    try {
      const fd = new FormData();
      fd.append('archivo', file);
      const res = await api.post('/solicitudes-salud/parse-excel', fd, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      setItemsDraft(res.data.items || []);
      setParseWarnings(res.data.warnings || []);
      const okMsg = `Archivo "${file.name}" cargado correctamente: ${res.data.total} funcionario(s) cargados en la tabla inferior. Revisa los datos y presiona "Enviar Solicitud a Dirección de Salud".`;
      setExcelStatus({ type: 'ok', text: okMsg });
      showToast('ok', okMsg);
    } catch (err: any) {
      const errMsg = err.response?.data?.error || 'No se pudo procesar el archivo Excel.';
      setExcelStatus({ type: 'err', text: errMsg });
      showToast('err', errMsg);
    } finally {
      setParsingExcel(false);
      e.target.value = '';
    }
  };

  const updateDraftRow = (idx: number, field: keyof ItemDraft, value: string) => {
    setItemsDraft((prev) => prev.map((row, i) => (i === idx ? { ...row, [field]: value } : row)));
  };

  const addDraftRow = () => {
    setItemsDraft((prev) => [...prev, { ...EMPTY_ITEM }]);
  };

  const removeDraftRow = (idx: number) => {
    setItemsDraft((prev) => (prev.length <= 1 ? [{ ...EMPTY_ITEM }] : prev.filter((_, i) => i !== idx)));
  };

  const handleEnviarSolicitud = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!estSeleccionado) {
      showToast('err', 'Debe seleccionar el establecimiento de Salud.');
      return;
    }
    const validItems = itemsDraft.filter((i) => i.nombres.trim() && i.apellidos.trim());
    if (validItems.length === 0) {
      showToast('err', 'Debe ingresar al menos un funcionario con Nombres y Apellidos.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.post('/solicitudes-salud', {
        establecimiento_id: Number(estSeleccionado),
        observacion_solicitante: obsSolicitante,
        items: validItems
      });
      showToast('ok', res.data.message);
      setItemsDraft([{ ...EMPTY_ITEM }]);
      setObsSolicitante('');
      setParseWarnings([]);
      setActiveTab('BANDEJA');
      await cargarSolicitudes();
    } catch (err: any) {
      showToast('err', err.response?.data?.error || 'Error al enviar la solicitud.');
    } finally {
      setSubmitting(false);
    }
  };

  const abrirDetalle = (sol: any) => {
    setSelectedSol(sol);
    setObsAprobacion(sol.observacion_aprobacion || '');
    setObsTi(sol.observacion_ti || '');
    setArchivosResultadosM365([]);
    setModalFeedback(null);
    setDestinatarioCorreo(sol.solicitante_email || sol.solicitante_username || '');
    setCcCorreo(ccCredencialesDefault || '');
    const map: Record<number, { estado_item: string; licencia_aprobada: string; correo_sugerido: string }> = {};
    for (const it of sol.items || []) {
      map[it.id] = {
        estado_item: it.estado_item === 'RECHAZADO' ? 'RECHAZADO' : 'APROBADO',
        licencia_aprobada: it.licencia_aprobada || '',
        correo_sugerido: it.correo_sugerido || ''
      };
    }
    setRevItems(map);
  };

  const asignarLicenciaATodosTi = (licCode: string) => {
    if (!selectedSol) return;
    setRevItems((prev) => {
      const next = { ...prev };
      for (const it of selectedSol.items || []) {
        if (it.estado_item === 'APROBADO' || it.estado_item === 'CREADO_M365') {
          next[it.id] = { ...(next[it.id] || { estado_item: 'APROBADO', correo_sugerido: it.correo_sugerido }), licencia_aprobada: licCode };
        }
      }
      return next;
    });
  };

  const guardarLicenciasTi = async (silent = false) => {
    if (!selectedSol) return false;
    setProcessingAction(true);
    try {
      const items = (selectedSol.items || [])
        .filter((it: any) => it.estado_item === 'APROBADO' || it.estado_item === 'CREADO_M365')
        .map((it: any) => ({
          id: it.id,
          licencia_aprobada: revItems[it.id]?.licencia_aprobada || '',
          correo_sugerido: revItems[it.id]?.correo_sugerido || it.correo_sugerido
        }));
      await api.put(`/solicitudes-salud/${selectedSol.id}/licencias-ti`, { items });
      if (!silent) {
        showToast('ok', 'Licencias asignadas por TI guardadas correctamente.');
      }
      await cargarSolicitudes();
      return true;
    } catch (err: any) {
      showToast('err', err.response?.data?.error || 'Error guardando licencias TI.');
      return false;
    } finally {
      setProcessingAction(false);
    }
  };

  const handleRevisar = async (accion: 'APROBAR' | 'RECHAZAR') => {
    if (!selectedSol) return;
    setProcessingAction(true);
    try {
      const items_revision = (selectedSol.items || []).map((it: any) => ({
        id: it.id,
        estado_item: revItems[it.id]?.estado_item || 'APROBADO',
        correo_sugerido: revItems[it.id]?.correo_sugerido || it.correo_sugerido
      }));
      const res = await api.post(`/solicitudes-salud/${selectedSol.id}/revisar`, {
        accion,
        observacion_aprobacion: obsAprobacion,
        items_revision
      });
      showToast('ok', res.data.message);
      setSelectedSol(null);
      await cargarSolicitudes();
      await cargarRepositorioLiberadas();
    } catch (err: any) {
      showToast('err', err.response?.data?.error || 'Error al revisar la solicitud.');
    } finally {
      setProcessingAction(false);
    }
  };

  const descargarCsvM365 = async (sol: any, licencia: string) => {
    try {
      // Guardar primero las licencias que TI definió en pantalla antes de exportar el CSV
      if (selectedSol && selectedSol.id === sol.id && sol.estado === 'APROBADA_SALUD') {
        const ok = await guardarLicenciasTi(true);
        if (!ok) return;
      }
      const res = await api.get(`/solicitudes-salud/${sol.id}/export-m365-csv?licencia=${licencia}`, {
        responseType: 'blob'
      });
      const suffix = licencia === 'TODAS' ? 'TODAS' : licencia.replace('O365_', '').replace('M365_', '');
      const url = window.URL.createObjectURL(new Blob([res.data], { type: 'text/csv;charset=utf-8;' }));
      const a = document.createElement('a');
      a.href = url;
      a.setAttribute('download', `Import_M365_${sol.codigo_solicitud}_${suffix}.csv`);
      document.body.appendChild(a);
      a.click();
      a.remove();
      showToast('ok', `CSV oficial de Microsoft 365 (${suffix}) descargado.`);
    } catch (err: any) {
      showToast('err', err.response?.data?.error || 'Error descargando CSV oficial M365.');
    }
  };

  const handleCompletarTi = async () => {
    if (!selectedSol) return;
    setProcessingAction(true);
    try {
      const res = await api.post(`/solicitudes-salud/${selectedSol.id}/completar-ti`, {
        observacion_ti: obsTi
      });
      showToast('ok', res.data.message);
      setSelectedSol(null);
      await cargarSolicitudes();
      await cargarRepositorioLiberadas();
    } catch (err: any) {
      showToast('err', err.response?.data?.error || 'Error marcando la solicitud como completada.');
    } finally {
      setProcessingAction(false);
    }
  };

  const handleProcesarResultadosM365 = async (enviarCorreo: boolean) => {
    setModalFeedback(null);
    if (!selectedSol || archivosResultadosM365.length === 0) {
      const msg = 'Primero selecciona uno o más archivos CSV de resultados descargados desde Microsoft 365.';
      setModalFeedback({ type: 'err', text: msg });
      showToast('err', msg);
      return;
    }
    if (enviarCorreo && !destinatarioCorreo.trim()) {
      const msg = 'Debes indicar el correo del Director destinatario.';
      setModalFeedback({ type: 'err', text: msg });
      showToast('err', msg);
      return;
    }
    setSendingResults(true);
    try {
      const fd = new FormData();
      for (const f of archivosResultadosM365) {
        fd.append('archivos', f);
      }
      fd.append('enviar_correo', enviarCorreo ? 'true' : 'false');
      fd.append('marcar_completada', enviarCorreo ? 'true' : 'false');
      fd.append('destinatario', destinatarioCorreo.trim());
      fd.append('cc', ccCorreo.trim());

      const res = await api.post(`/solicitudes-salud/${selectedSol.id}/procesar-resultados-m365`, fd, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });

      // Descargar copia local del Excel corporativo unificado
      if (res.data.excel_base64 && res.data.excel_filename) {
        const bytes = Uint8Array.from(atob(res.data.excel_base64), (c) => c.charCodeAt(0));
        const blob = new Blob([bytes], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        });
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.setAttribute('download', res.data.excel_filename);
        document.body.appendChild(a);
        a.click();
        a.remove();
      }

      setModalFeedback({ type: 'ok', text: res.data.message });
      showToast('ok', res.data.message);
      if (enviarCorreo) {
        setSelectedSol(null);
        await cargarSolicitudes();
      }
    } catch (err: any) {
      const errMsg = err.response?.data?.error || 'Error procesando los CSV de resultados de Microsoft 365.';
      setModalFeedback({ type: 'err', text: errMsg });
      showToast('err', errMsg);
    } finally {
      setSendingResults(false);
    }
  };

  const abrirModalNotificaciones = async () => {
    try {
      const res = await api.get('/solicitudes-salud/notificaciones-config');
      if (res.data?.config) {
        setNotifConfig({
          correos_aprobadores_salud: res.data.config.correos_aprobadores_salud || '',
          correos_ti: res.data.config.correos_ti || '',
          correos_cc_credenciales: res.data.config.correos_cc_credenciales || '',
          notificar_nueva_solicitud: res.data.config.notificar_nueva_solicitud !== false,
          notificar_resolucion_salud: res.data.config.notificar_resolucion_salud !== false
        });
      }
      setShowNotifModal(true);
    } catch (err: any) {
      showToast('err', err.response?.data?.error || 'Error cargando configuración de notificaciones.');
    }
  };

  const handleGuardarNotifConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingNotif(true);
    try {
      const res = await api.put('/solicitudes-salud/notificaciones-config', notifConfig);
      if (res.data?.config?.correos_cc_credenciales !== undefined) {
        setCcCredencialesDefault(res.data.config.correos_cc_credenciales || '');
      }
      showToast('ok', res.data.message || 'Notificaciones guardadas.');
      setShowNotifModal(false);
    } catch (err: any) {
      showToast('err', err.response?.data?.error || 'Error guardando configuración de notificaciones.');
    } finally {
      setSavingNotif(false);
    }
  };

  const abrirNominaEstablecimiento = async (filtro: string, initialSearch = '') => {
    setNominaEstFiltro(filtro);
    setNominaEstSearch(initialSearch);
    setEditingCargoId(null);
    setShowNominaEstModal(true);
    setNominaEstLoading(true);
    try {
      const res = await api.get(`/solicitudes-salud/establecimiento-usuarios?filtro=${filtro}`);
      setNominaEstUsers(res.data.usuarios || []);
    } catch (err: any) {
      showToast('err', err.response?.data?.error || 'Error cargando funcionarios del establecimiento.');
      setNominaEstUsers([]);
    } finally {
      setNominaEstLoading(false);
    }
  };

  const exportarNominaEstExcel = async () => {
    try {
      const res = await api.get(`/solicitudes-salud/establecimiento-usuarios/export-excel?filtro=${nominaEstFiltro}`, {
        responseType: 'blob'
      });
      const safeName = String(resumenEstablecimiento?.nombre || 'CESFAM').replace(/[^a-zA-Z0-9_-]/g, '_');
      const url = window.URL.createObjectURL(new Blob([res.data]));
      const a = document.createElement('a');
      a.href = url;
      a.setAttribute('download', `Nomina_${safeName}_${nominaEstFiltro}.xlsx`);
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch {
      showToast('err', 'Error exportando nómina a Excel.');
    }
  };

  const imprimirNominaEstPdf = (lista: any[]) => {
    const win = window.open('', '_blank', 'width=1050,height=780');
    if (!win) return;
    const estNombre = resumenEstablecimiento ? `[${resumenEstablecimiento.codigo_unidad}] ${resumenEstablecimiento.nombre}` : 'Establecimiento Salud';
    const filtroLabel: Record<string, string> = {
      ACTIVOS: 'Cuentas Activas',
      E3: 'Office 365 E3',
      E1_BASIC: 'Office 365 E1 + Business Basic',
      SIN_LICENCIA: 'Sin Licencia Activa',
      TODAS: 'Todas las Cuentas'
    };
    const rowsHtml = lista
      .map(
        (u, idx) => `
      <tr>
        <td>${idx + 1}</td>
        <td><strong>${u.nombre_completo || ''}</strong></td>
        <td style="font-family:monospace">${u.email || ''}</td>
        <td>${u.cargo || '-'}</td>
        <td>${u.licencias || '-'}</td>
        <td>${u.cuenta_bloqueada ? 'BLOQUEADA' : u.estado_cuenta}</td>
      </tr>`
      )
      .join('');
    win.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Nómina ${estNombre}</title>
      <style>
        body { font-family: Segoe UI, Arial, sans-serif; color: #1e293b; padding: 24px; }
        h1 { color: #016098; font-size: 18px; margin: 0 0 4px; }
        p { color: #64748b; font-size: 12px; margin: 0 0 16px; }
        table { width: 100%; border-collapse: collapse; font-size: 11px; }
        th { background: #016098; color: #fff; text-align: left; padding: 7px 8px; }
        td { border-bottom: 1px solid #e2e8f0; padding: 6px 8px; }
        tr:nth-child(even) td { background: #f8fafc; }
      </style></head><body>
      <h1>Nómina de Funcionarios Microsoft 365 — ${estNombre}</h1>
      <p>Filtro: <strong>${filtroLabel[nominaEstFiltro] || nominaEstFiltro}</strong> · Total: <strong>${lista.length}</strong> funcionario(s) · Fecha: ${new Date().toLocaleString('es-CL')}</p>
      <table><thead><tr><th>#</th><th>Nombre Completo</th><th>Correo M365</th><th>Cargo</th><th>Licencia</th><th>Estado</th></tr></thead><tbody>${rowsHtml}</tbody></table>
      <script>window.onload = function(){ window.print(); };</script>
      </body></html>`);
    win.document.close();
  };

  const handleGuardarCargoEst = async (userId: number) => {
    if (!editingCargoVal.trim()) return;
    setSavingCargoId(userId);
    try {
      const res = await api.put(`/solicitudes-salud/establecimiento-usuarios/${userId}/cargo`, {
        cargo: editingCargoVal.trim()
      });
      setNominaEstUsers((prev) =>
        prev.map((u) => (u.id === userId ? { ...u, cargo: res.data.cargo } : u))
      );
      setEditingCargoId(null);
      showToast('ok', res.data.message || 'Cargo actualizado.');
      cargarSolicitudes();
    } catch (err: any) {
      showToast('err', err.response?.data?.error || 'Error actualizando el cargo.');
    } finally {
      setSavingCargoId(null);
    }
  };

  const getEstadoBadge = (estado: string) => {
    switch (estado) {
      case 'PENDIENTE_APROBACION':
        return { label: 'Pendiente Dirección Salud', cls: 'bg-amber-100 text-amber-900 border-amber-200', icon: Clock };
      case 'APROBADA_SALUD':
        return { label: 'Aprobada — Lista para TI', cls: 'bg-blue-100 text-[#016098] border-blue-200', icon: ShieldCheck };
      case 'COMPLETADA':
        return { label: 'Completada por TI', cls: 'bg-emerald-100 text-emerald-800 border-emerald-200', icon: CheckCircle2 };
      case 'RECHAZADA':
        return { label: 'Rechazada', cls: 'bg-rose-100 text-rose-800 border-rose-200', icon: XCircle };
      default:
        return { label: estado, cls: 'bg-slate-100 text-slate-700 border-slate-200', icon: Clock };
    }
  };

  const solicitudesFiltradas = solicitudes.filter((s) => {
    if (filtroEstado && s.estado !== filtroEstado) return false;
    const tipoSol = String(s.tipo_solicitud || 'CREACION').toUpperCase();
    if (filtroTipo && tipoSol !== filtroTipo) return false;
    if (busqueda.trim()) {
      const q = busqueda.trim().toLowerCase();
      const matchHead =
        String(s.codigo_solicitud || '').toLowerCase().includes(q) ||
        String(s.establecimiento_nombre || '').toLowerCase().includes(q) ||
        String(s.solicitante_nombre || '').toLowerCase().includes(q);
      const matchItem = (s.items || []).some(
        (it: any) =>
          String(it.nombre_completo || '').toLowerCase().includes(q) ||
          String(it.correo_sugerido || '').toLowerCase().includes(q) ||
          String(it.rut || '').toLowerCase().includes(q) ||
          String(it.establecimiento_origen_nombre || '').toLowerCase().includes(q) ||
          String(it.establecimiento_destino_nombre || '').toLowerCase().includes(q)
      );
      if (!matchHead && !matchItem) return false;
    }
    return true;
  });

  const countPend = solicitudes.filter((s) => s.estado === 'PENDIENTE_APROBACION').length;
  const countAprob = solicitudes.filter((s) => s.estado === 'APROBADA_SALUD').length;
  const countComp = solicitudes.filter((s) => s.estado === 'COMPLETADA').length;
  const countRech = solicitudes.filter((s) => s.estado === 'RECHAZADA').length;

  return (
    <div className="space-y-6">
      {/* Cabecera */}
      <div className="bg-white p-5 rounded-2xl shadow-sm border border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-teal-50 text-teal-800 border border-teal-200 mb-1">
            <Building2 className="w-3.5 h-3.5" />
            <span>Flujo Oficial Área de Salud (@cmds-salud.cl)</span>
          </div>
          <h1 className="text-2xl font-extrabold text-[#016098]">
            Solicitudes de Cuentas y Licencias Salud
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Creación de cuentas, Liberación de licencias (retención 5 años) y Traslados entre establecimientos · Flujo: Establecimiento → Dirección de Salud → TI.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('BANDEJA')}
            className={`px-4 py-2 rounded-xl text-xs font-extrabold transition cursor-pointer ${
              activeTab === 'BANDEJA'
                ? 'bg-[#016098] text-white shadow'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            Bandeja ({solicitudes.length})
          </button>
          {permisos.puede_crear && (
            <button
              type="button"
              onClick={() => setActiveTab('NUEVA')}
              className={`px-4 py-2 rounded-xl text-xs font-extrabold flex items-center gap-1.5 transition cursor-pointer ${
                activeTab === 'NUEVA'
                  ? 'bg-[#39BABD] text-white shadow'
                  : 'bg-teal-50 text-teal-800 border border-teal-200 hover:bg-teal-100'
              }`}
            >
              <UserPlus className="w-4 h-4" />
              <span>Nueva Solicitud</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setActiveTab('REPOSITORIO');
              cargarRepositorioLiberadas();
            }}
            className={`px-4 py-2 rounded-xl text-xs font-extrabold flex items-center gap-1.5 transition cursor-pointer ${
              activeTab === 'REPOSITORIO'
                ? 'bg-amber-600 text-white shadow'
                : 'bg-amber-50 text-amber-900 border border-amber-200 hover:bg-amber-100'
            }`}
          >
            <Archive className="w-4 h-4" />
            <span>Repositorio Liberadas 5A ({repoLiberadas.length})</span>
          </button>
          {permisos.puede_exportar_ti && (
            <button
              type="button"
              onClick={abrirModalNotificaciones}
              className="px-3.5 py-2 rounded-xl bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
              title="Configurar correos automáticos de notificación para Dirección de Salud y TI"
            >
              <Bell className="w-3.5 h-3.5 text-[#016098]" />
              <span>Notificaciones</span>
            </button>
          )}
        </div>
      </div>

      {!dbConnected && (
        <div className="p-4 rounded-2xl bg-rose-50 border-2 border-rose-400 text-rose-900 text-xs font-bold flex items-start gap-2.5 shadow-sm">
          <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
          <div>
            <div className="text-sm font-extrabold">
              Base de datos central PostgreSQL desconectada (modo solo lectura temporal)
            </div>
            <p className="font-medium mt-0.5">
              Por seguridad, el ingreso de nuevas solicitudes, aprobaciones y cambios de cargo está bloqueado temporalmente hasta que se restablezca la conexión con PostgreSQL (el sistema reintenta reconectar automáticamente cada 30 segundos).
            </p>
          </div>
        </div>
      )}

      {feedback && (
        <div
          className={`p-3.5 rounded-xl text-xs font-bold border flex items-center justify-between ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} className="underline ml-4 cursor-pointer">
            Cerrar
          </button>
        </div>
      )}

      {/* Indicador de Licencias Disponibles Salud (visible para Aprobador Dirección de Salud y TI) */}
      {(permisos.puede_aprobar || permisos.puede_exportar_ti) && disponibilidadSalud && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Card Office 365 E3 */}
          {(() => {
            const e3 = disponibilidadSalud.e3 || { total: 0, asignadas: 0, disponibles: 0 };
            const pctUso = e3.total > 0 ? Math.min(100, Math.round((e3.asignadas / e3.total) * 100)) : 0;
            return (
              <div className="bg-white p-4 rounded-2xl shadow-sm border border-blue-200 flex flex-col justify-between gap-2.5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-blue-100 text-[#016098] uppercase">
                      Office 365 E3 — Escritorio + Web + Teams
                    </span>
                    <p className="text-[11px] text-slate-600 mt-1.5 leading-snug">
                      <strong>Perfil recomendado:</strong> Directivos, Jefaturas, Médicos, Cirujanos Dentistas, Enfermeras, Administrativos y profesionales que requieren <strong>Office instalado en el PC</strong> (Word, Excel, PowerPoint escritorio), correo, OneDrive (1 TB) y Microsoft Teams.
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-[10px] font-bold uppercase text-slate-500">Disponibles</div>
                    <div className="text-xl font-black text-[#016098]">
                      {e3.disponibles.toLocaleString('es-CL')}
                      <span className="text-xs font-bold text-slate-400">
                        {' '}
                        / {e3.total.toLocaleString('es-CL')}
                      </span>
                    </div>
                  </div>
                </div>
                <div className="space-y-1">
                  <div className="w-full h-2 rounded-full bg-slate-100 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all ${pctUso >= 90 ? 'bg-rose-500' : pctUso >= 80 ? 'bg-amber-500' : 'bg-[#016098]'}`}
                      style={{ width: `${pctUso}%` }}
                    />
                  </div>
                  <div className="flex justify-between text-[10px] text-slate-500 font-semibold">
                    <span>Asignadas: {e3.asignadas.toLocaleString('es-CL')} ({pctUso}%)</span>
                    <span>Libres: {e3.disponibles.toLocaleString('es-CL')}</span>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Card Office 365 E1 + Business Basic (Unificadas) */}
          {(() => {
            const e1u = disponibilidadSalud.e1_unificada || {
              total: 0,
              asignadas: 0,
              disponibles: 0,
              detalle_e1: { disponibles: 0, total: 0 },
              detalle_basic: { disponibles: 0, total: 0 }
            };
            const pctUso = e1u.total > 0 ? Math.min(100, Math.round((e1u.asignadas / e1u.total) * 100)) : 0;
            return (
              <div className="bg-white p-4 rounded-2xl shadow-sm border border-teal-200 flex flex-col justify-between gap-2.5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-teal-100 text-teal-900 uppercase">
                      Office 365 E1 + Business Basic (Unificadas) — Solo Web
                    </span>
                    <p className="text-[11px] text-slate-600 mt-1.5 leading-snug">
                      <strong>Perfil recomendado:</strong> Personal operativo, Auxiliares de Servicio, Conductores, TENS o personal de apoyo que requiere <strong>correo institucional y Office en navegador web</strong> (sin aplicaciones instaladas en PC).
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-[10px] font-bold uppercase text-slate-500">Disponibles</div>
                    <div className="text-xl font-black text-teal-700">
                      {e1u.disponibles.toLocaleString('es-CL')}
                      <span className="text-xs font-bold text-slate-400">
                        {' '}
                        / {e1u.total.toLocaleString('es-CL')}
                      </span>
                    </div>
                  </div>
                </div>
                <div className="space-y-1">
                  <div className="w-full h-2 rounded-full bg-slate-100 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all ${pctUso >= 90 ? 'bg-rose-500' : pctUso >= 80 ? 'bg-amber-500' : 'bg-[#39BABD]'}`}
                      style={{ width: `${pctUso}%` }}
                    />
                  </div>
                  <div className="flex flex-wrap justify-between gap-1 text-[10px] text-slate-500 font-semibold">
                    <span>
                      Desglose libres: E1 ({(e1u.detalle_e1?.disponibles || 0).toLocaleString('es-CL')}/
                      {(e1u.detalle_e1?.total || 0).toLocaleString('es-CL')}) · Business Basic (
                      {(e1u.detalle_basic?.disponibles || 0).toLocaleString('es-CL')}/
                      {(e1u.detalle_basic?.total || 0).toLocaleString('es-CL')})
                    </span>
                    <span>Uso total: {pctUso}%</span>
                  </div>
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* Mini-Dashboard del Establecimiento (visible para Directores de Establecimientos de Salud) */}
      {resumenEstablecimiento && (
        <div className="bg-white p-5 rounded-2xl shadow-sm border border-teal-200 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-teal-700">
                Resumen Actual de tu Establecimiento en Microsoft 365
              </span>
              <h2 className="text-base font-extrabold text-[#016098]">
                [{resumenEstablecimiento.codigo_unidad}] {resumenEstablecimiento.nombre}
              </h2>
            </div>
            {resumenEstablecimiento.cuentas_bloqueadas > 0 && (
              <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-rose-50 text-rose-800 border border-rose-200">
                {resumenEstablecimiento.cuentas_bloqueadas} cuenta(s) bloqueada(s)
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <button
              type="button"
              onClick={() => abrirNominaEstablecimiento('ACTIVOS')}
              className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 hover:border-slate-400 hover:shadow-sm text-left transition cursor-pointer group"
            >
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase text-slate-500">Cuentas Activas</span>
                <span className="text-[10px] font-bold text-[#016098] group-hover:underline">Ver →</span>
              </div>
              <div className="text-2xl font-black text-slate-800 mt-0.5">
                {resumenEstablecimiento.cuentas_activas.toLocaleString('es-CL')}
              </div>
              <div className="text-[10px] text-slate-500">Total registradas: {resumenEstablecimiento.total_cuentas}</div>
            </button>

            <button
              type="button"
              onClick={() => abrirNominaEstablecimiento('E3')}
              className="p-3.5 rounded-xl bg-blue-50/70 border border-blue-200 hover:border-[#016098] hover:shadow-sm text-left transition cursor-pointer group"
            >
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase text-[#016098]">Office 365 E3</span>
                <span className="text-[10px] font-bold text-[#016098] group-hover:underline">Ver →</span>
              </div>
              <div className="text-2xl font-black text-[#016098] mt-0.5">
                {resumenEstablecimiento.licencias_e3.toLocaleString('es-CL')}
              </div>
              <div className="text-[10px] text-blue-700">Escritorio + Web + Teams</div>
            </button>

            <button
              type="button"
              onClick={() => abrirNominaEstablecimiento('E1_BASIC')}
              className="p-3.5 rounded-xl bg-teal-50/70 border border-teal-200 hover:border-teal-500 hover:shadow-sm text-left transition cursor-pointer group"
            >
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase text-teal-800">E1 + Business Basic</span>
                <span className="text-[10px] font-bold text-teal-800 group-hover:underline">Ver →</span>
              </div>
              <div className="text-2xl font-black text-teal-800 mt-0.5">
                {resumenEstablecimiento.licencias_e1_unificadas.toLocaleString('es-CL')}
              </div>
              <div className="text-[10px] text-teal-700">
                E1: {resumenEstablecimiento.licencias_e1} · Basic: {resumenEstablecimiento.licencias_basic}
              </div>
            </button>

            <button
              type="button"
              onClick={() => abrirNominaEstablecimiento('SIN_LICENCIA')}
              className="p-3.5 rounded-xl bg-amber-50/70 border border-amber-200 hover:border-amber-500 hover:shadow-sm text-left transition cursor-pointer group"
            >
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase text-amber-800">Sin Licencia Activa</span>
                <span className="text-[10px] font-bold text-amber-800 group-hover:underline">Ver →</span>
              </div>
              <div className="text-2xl font-black text-amber-900 mt-0.5">
                {resumenEstablecimiento.sin_licencia.toLocaleString('es-CL')}
              </div>
              <div className="text-[10px] text-amber-700">Cuentas activas sin plan</div>
            </button>
          </div>

          {resumenEstablecimiento.top_cargos && resumenEstablecimiento.top_cargos.length > 0 && (
            <div className="pt-2 border-t border-slate-100">
              <div className="flex items-center justify-between gap-2 mb-2">
                <div className="text-[10px] font-bold uppercase text-slate-500">
                  Principales Cargos Activos en el Establecimiento ({resumenEstablecimiento.total_cargos_distintos || resumenEstablecimiento.top_cargos.length} cargos distintos · clic para ver nómina)
                </div>
                {mostrarTodosCargos && (
                  <button
                    type="button"
                    onClick={() => setMostrarTodosCargos(false)}
                    className="text-[10px] font-bold text-[#016098] hover:underline cursor-pointer"
                  >
                    Mostrar solo Top 6
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(mostrarTodosCargos && resumenEstablecimiento.todos_cargos
                  ? resumenEstablecimiento.todos_cargos
                  : resumenEstablecimiento.top_cargos
                ).map((c: any) => (
                  <button
                    key={c.cargo}
                    type="button"
                    onClick={() => abrirNominaEstablecimiento('ACTIVOS', c.cargo)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-100 hover:bg-blue-50 text-slate-700 border border-slate-200 hover:border-[#016098] transition cursor-pointer"
                  >
                    <span>{c.cargo}</span>
                    <strong className="px-1.5 py-0.2 rounded-full bg-[#016098] text-white text-[10px]">
                      {c.cantidad}
                    </strong>
                  </button>
                ))}
                {!mostrarTodosCargos && resumenEstablecimiento.otros_cargos_cantidad > 0 && (
                  <button
                    type="button"
                    onClick={() => setMostrarTodosCargos(true)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-50 hover:bg-amber-100 text-amber-900 border border-dashed border-amber-400 transition cursor-pointer"
                    title="Desplegar resumen completo de todos los cargos del establecimiento"
                  >
                    <span>+ Otros cargos</span>
                    <strong className="px-1.5 py-0.2 rounded-full bg-amber-600 text-white text-[10px]">
                      {resumenEstablecimiento.otros_cargos_cantidad}
                    </strong>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tarjetas Resumen Rápido */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => {
            setActiveTab('BANDEJA');
            setFiltroEstado(filtroEstado === 'PENDIENTE_APROBACION' ? '' : 'PENDIENTE_APROBACION');
          }}
          className={`p-4 rounded-2xl border text-left transition cursor-pointer ${
            filtroEstado === 'PENDIENTE_APROBACION' ? 'bg-amber-50 border-amber-400 shadow-sm' : 'bg-white border-slate-200 hover:border-amber-300'
          }`}
        >
          <div className="text-[11px] font-bold uppercase text-amber-700">Pendientes Dirección Salud</div>
          <div className="text-2xl font-black text-amber-900 mt-1">{countPend}</div>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab('BANDEJA');
            setFiltroEstado(filtroEstado === 'APROBADA_SALUD' ? '' : 'APROBADA_SALUD');
          }}
          className={`p-4 rounded-2xl border text-left transition cursor-pointer ${
            filtroEstado === 'APROBADA_SALUD' ? 'bg-blue-50 border-[#016098] shadow-sm' : 'bg-white border-slate-200 hover:border-blue-300'
          }`}
        >
          <div className="text-[11px] font-bold uppercase text-[#016098]">Aprobadas — Cola TI</div>
          <div className="text-2xl font-black text-[#016098] mt-1">{countAprob}</div>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab('BANDEJA');
            setFiltroEstado(filtroEstado === 'COMPLETADA' ? '' : 'COMPLETADA');
          }}
          className={`p-4 rounded-2xl border text-left transition cursor-pointer ${
            filtroEstado === 'COMPLETADA' ? 'bg-emerald-50 border-emerald-400 shadow-sm' : 'bg-white border-slate-200 hover:border-emerald-300'
          }`}
        >
          <div className="text-[11px] font-bold uppercase text-emerald-700">Completadas en M365</div>
          <div className="text-2xl font-black text-emerald-900 mt-1">{countComp}</div>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab('BANDEJA');
            setFiltroEstado(filtroEstado === 'RECHAZADA' ? '' : 'RECHAZADA');
          }}
          className={`p-4 rounded-2xl border text-left transition cursor-pointer ${
            filtroEstado === 'RECHAZADA' ? 'bg-rose-50 border-rose-400 shadow-sm' : 'bg-white border-slate-200 hover:border-rose-300'
          }`}
        >
          <div className="text-[11px] font-bold uppercase text-rose-700">Rechazadas</div>
          <div className="text-2xl font-black text-rose-900 mt-1">{countRech}</div>
        </button>
      </div>

      {/* =====================================================================
          PESTAÑA 1: BANDEJA DE SOLICITUDES
      ===================================================================== */}
      {activeTab === 'BANDEJA' && (
        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
          <div className="p-4 bg-slate-50 border-b border-slate-200 flex flex-col md:flex-row gap-3 items-center justify-between">
            <input
              type="text"
              value={busqueda}
              onChange={(e) => setBusqueda(e.target.value)}
              placeholder="Buscar por código, CESFAM, solicitante, RUT o correo..."
              className="w-full md:w-96 rounded-xl border border-slate-300 px-3.5 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-[#016098]"
            />
            <div className="flex flex-wrap items-center gap-2 w-full md:w-auto">
              <select
                value={filtroTipo}
                onChange={(e) => setFiltroTipo(e.target.value)}
                className="flex-1 md:flex-none rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-700"
              >
                <option value="">Tipo: Todos</option>
                <option value="CREACION">Creación de Cuenta</option>
                <option value="LIBERACION">Liberación de Licencia (5A)</option>
                <option value="TRASLADO">Traslado de Establecimiento</option>
              </select>
              <select
                value={filtroEstado}
                onChange={(e) => setFiltroEstado(e.target.value)}
                className="flex-1 md:flex-none rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-700"
              >
                <option value="">Estado: Todos</option>
                <option value="PENDIENTE_APROBACION">Pendiente Dirección Salud</option>
                <option value="APROBADA_SALUD">Aprobada — Lista para TI</option>
                <option value="COMPLETADA">Completada por TI</option>
                <option value="RECHAZADA">Rechazada</option>
              </select>
              <button
                type="button"
                onClick={cargarSolicitudes}
                className="px-3 py-2 rounded-xl bg-[#016098] text-white text-xs font-bold hover:bg-[#024a8d] cursor-pointer"
                title="Actualizar"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          {loading ? (
            <div className="p-10 text-center text-xs text-slate-500">Cargando solicitudes de Salud...</div>
          ) : solicitudesFiltradas.length === 0 ? (
            <div className="p-12 text-center text-xs text-slate-500">
              No hay solicitudes registradas para el filtro actual.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[11px] uppercase text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="py-3 px-4 font-bold">Código / Fecha</th>
                    <th className="py-3 px-4 font-bold">Establecimiento Salud</th>
                    <th className="py-3 px-4 font-bold">Solicitante</th>
                    <th className="py-3 px-4 font-bold text-center">Cuentas</th>
                    <th className="py-3 px-4 font-bold">Licencias</th>
                    <th className="py-3 px-4 font-bold text-center">Estado</th>
                    <th className="py-3 px-4 font-bold text-right">Acción</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {solicitudesFiltradas.map((s) => {
                    const tipoSol = String(s.tipo_solicitud || 'CREACION').toUpperCase();
                    const tipoBadge = getTipoBadge(tipoSol);
                    const badge = getEstadoBadge(s.estado);
                    const BadgeIcon = badge.icon;
                    const licMap = s.resumen_aprobadas || {};
                    const hasAnyAssignedLic =
                      (licMap.O365_E3 || 0) + (licMap.O365_E1 || 0) + (licMap.M365_BUSINESS_BASIC || 0) > 0;
                    return (
                      <tr key={s.id} className="hover:bg-slate-50/80 transition">
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-mono font-extrabold text-[#016098]">{s.codigo_solicitud}</span>
                            <span className={`px-2 py-0.5 rounded-full text-[9px] font-extrabold border ${tipoBadge.cls}`}>
                              {tipoBadge.label}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {new Date(s.created_at).toLocaleString('es-CL')}
                          </div>
                        </td>
                        <td className="py-3 px-4 font-bold text-slate-800">{s.establecimiento_nombre}</td>
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-800">{s.solicitante_nombre}</div>
                          <div className="text-[11px] text-slate-400 font-mono">{s.solicitante_username}</div>
                        </td>
                        <td className="py-3 px-4 text-center">
                          <span className="px-2.5 py-1 rounded-full bg-slate-100 font-extrabold text-slate-800">
                            {s.total_items}
                          </span>
                        </td>
                        <td className="py-3 px-4">
                          {tipoSol === 'LIBERACION' ? (
                            <span className="text-[11px] font-semibold text-amber-800">
                              Desactivar + Liberar (5A)
                            </span>
                          ) : tipoSol === 'TRASLADO' ? (
                            <span className="text-[11px] font-semibold text-violet-800">
                              Conserva cuenta y licencia
                            </span>
                          ) : hasAnyAssignedLic ? (
                            <div className="flex flex-wrap gap-1">
                              {licMap.O365_E3 > 0 && (
                                <span className="px-2 py-0.5 rounded bg-blue-100 text-[#016098] font-bold text-[10px]">
                                  E3: {licMap.O365_E3}
                                </span>
                              )}
                              {licMap.O365_E1 > 0 && (
                                <span className="px-2 py-0.5 rounded bg-teal-100 text-teal-800 font-bold text-[10px]">
                                  E1: {licMap.O365_E1}
                                </span>
                              )}
                              {licMap.M365_BUSINESS_BASIC > 0 && (
                                <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-800 font-bold text-[10px]">
                                  Basic: {licMap.M365_BUSINESS_BASIC}
                                </span>
                              )}
                            </div>
                          ) : (
                            <span className="text-[11px] italic text-slate-400">Por definir TI</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-center">
                          <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-extrabold border ${badge.cls}`}>
                            <BadgeIcon className="w-3 h-3" />
                            {badge.label}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right">
                          <button
                            type="button"
                            onClick={() => abrirDetalle(s)}
                            className="px-3 py-1.5 rounded-lg bg-[#016098] hover:bg-[#024a8d] text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>
                              {s.estado === 'PENDIENTE_APROBACION' && permisos.puede_aprobar
                                ? 'Revisar / Aprobar'
                                : s.estado === 'APROBADA_SALUD' && permisos.puede_exportar_ti
                                ? tipoSol === 'CREACION'
                                  ? 'Descargar CSV TI'
                                  : 'Ejecutar Script TI'
                                : 'Ver Detalle'}
                            </span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* =====================================================================
          PESTAÑA 2: NUEVA SOLICITUD (CREACIÓN / LIBERACIÓN 5 AÑOS / TRASLADO)
      ===================================================================== */}
      {activeTab === 'NUEVA' && permisos.puede_crear && (
        <div className="space-y-5">
          {/* Selector de Tipo de Solicitud */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <button
              type="button"
              onClick={() => setTipoNuevaSol('CREACION')}
              className={`p-4 rounded-2xl border-2 text-left transition cursor-pointer ${
                tipoNuevaSol === 'CREACION'
                  ? 'bg-teal-50 border-[#39BABD] shadow-sm'
                  : 'bg-white border-slate-200 hover:border-teal-300'
              }`}
            >
              <div className="flex items-center gap-2 text-sm font-extrabold text-[#016098]">
                <UserPlus className="w-4 h-4 text-[#39BABD]" />
                <span>1. Creación de Cuentas</span>
              </div>
              <p className="text-[11px] text-slate-600 mt-1">
                Solicitar nuevos correos <code>@cmds-salud.cl</code> (ingreso manual o carga masiva Excel).
              </p>
            </button>

            <button
              type="button"
              onClick={() => {
                setTipoNuevaSol('LIBERACION');
                setSearchFuncQ('');
              }}
              className={`p-4 rounded-2xl border-2 text-left transition cursor-pointer ${
                tipoNuevaSol === 'LIBERACION'
                  ? 'bg-amber-50 border-amber-500 shadow-sm'
                  : 'bg-white border-slate-200 hover:border-amber-300'
              }`}
            >
              <div className="flex items-center gap-2 text-sm font-extrabold text-amber-900">
                <UserMinus className="w-4 h-4 text-amber-600" />
                <span>2. Liberación de Licencia (5 Años)</span>
              </div>
              <p className="text-[11px] text-slate-600 mt-1">
                Desactivar cuenta y liberar licencia manteniendo respaldo sin eliminar por 5 años.
              </p>
            </button>

            <button
              type="button"
              onClick={() => {
                setTipoNuevaSol('TRASLADO');
                setSearchFuncQ('');
              }}
              className={`p-4 rounded-2xl border-2 text-left transition cursor-pointer ${
                tipoNuevaSol === 'TRASLADO'
                  ? 'bg-violet-50 border-violet-500 shadow-sm'
                  : 'bg-white border-slate-200 hover:border-violet-300'
              }`}
            >
              <div className="flex items-center gap-2 text-sm font-extrabold text-violet-900">
                <ArrowRightLeft className="w-4 h-4 text-violet-600" />
                <span>3. Traslado de Establecimiento</span>
              </div>
              <p className="text-[11px] text-slate-600 mt-1">
                Cambiar funcionarios entre CESFAM/unidades manteniendo su correo y licencia activa.
              </p>
            </button>
          </div>

          {tipoNuevaSol === 'CREACION' && (
          <form onSubmit={handleEnviarSolicitud} className="space-y-5">
          {/* Bloque A: Datos del Establecimiento + Carga Masiva Excel */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white p-5 rounded-2xl shadow-sm border border-slate-200 space-y-3">
              <h2 className="text-sm font-extrabold text-[#016098]">1. Establecimiento Solicitante</h2>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Establecimiento / Unidad de Salud *
                </label>
                {user?.rol_acceso === 'SOLICITANTE_SALUD' ? (
                  <div className="w-full rounded-xl border border-teal-300 bg-teal-50/70 px-3.5 py-2.5 text-xs font-extrabold text-teal-950 flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2">
                      <Building2 className="w-4 h-4 text-teal-700 shrink-0" />
                      {establecimientoAsignado
                        ? `[${establecimientoAsignado.codigo_unidad}] ${establecimientoAsignado.nombre}`
                        : establecimientosSalud.find((e) => String(e.id) === String(estSeleccionado))?.nombre ||
                          'Establecimiento asignado a tu cuenta'}
                    </span>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-teal-200/80 text-teal-900">
                      Fijo
                    </span>
                  </div>
                ) : (
                  <select
                    required
                    value={estSeleccionado}
                    onChange={(e) => setEstSeleccionado(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold text-slate-800"
                  >
                    <option value="">-- Seleccione CESFAM / Unidad de Salud --</option>
                    {establecimientosSalud.map((est) => (
                      <option key={est.id} value={est.id}>
                        [{est.codigo_unidad}] {est.nombre}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Observación / Justificación General (opcional)
                </label>
                <input
                  type="text"
                  value={obsSolicitante}
                  onChange={(e) => setObsSolicitante(e.target.value)}
                  placeholder="Ej: Ingreso dotación nueva campaña invierno / reemplazos mes actual"
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
            </div>

            <div className="bg-teal-50/60 p-5 rounded-2xl shadow-sm border border-teal-200 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-extrabold text-teal-900 flex items-center gap-1.5">
                  <FileSpreadsheet className="w-4 h-4 text-teal-700" />
                  <span>Carga Masiva desde Excel (Ideal para 10, 30 o más cuentas)</span>
                </h2>
              </div>
              <p className="text-xs text-teal-800">
                Descarga la plantilla oficial, llénala con tus funcionarios y súbela aquí. El sistema normalizará los nombres, cargos y generará los correos <code>@cmds-salud.cl</code> sin duplicados automáticamente.
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={descargarPlantilla}
                  className="px-3.5 py-2 rounded-xl bg-white hover:bg-teal-100 text-teal-900 border border-teal-300 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>1. Descargar Plantilla Excel</span>
                </button>

                <label className="px-3.5 py-2 rounded-xl bg-[#016098] hover:bg-[#024a8d] text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  <span>{parsingExcel ? 'Leyendo Excel...' : '2. Subir Excel de Funcionarios'}</span>
                  <input
                    type="file"
                    accept=".xlsx,.xls,.csv"
                    onChange={handleSubirExcel}
                    disabled={parsingExcel}
                    className="hidden"
                  />
                </label>
              </div>
              {excelStatus && (
                <div
                  className={`p-3 rounded-xl text-xs font-bold border flex items-start gap-2 ${
                    excelStatus.type === 'ok'
                      ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                      : 'bg-rose-50 border-rose-300 text-rose-800'
                  }`}
                >
                  {excelStatus.type === 'ok' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  )}
                  <span>{excelStatus.text}</span>
                </div>
              )}
              {parseWarnings.length > 0 && (
                <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-[11px] text-amber-900">
                  <strong>Advertencias del archivo:</strong> {parseWarnings.join(' · ')}
                </div>
              )}
            </div>
          </div>

          {/* Aviso Obligatorio: Dos nombres y dos apellidos */}
          <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-300 text-xs text-amber-950 flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <strong>Importante antes de ingresar la solicitud:</strong> Debe ingresar los{' '}
              <strong>dos nombres y los dos apellidos completos</strong> de cada funcionario (ej: <em>JUAN CARLOS</em> /{' '}
              <em>PEREZ SOTO</em>).
            </div>
          </div>

          {/* Bloque B: Grilla editable de funcionarios */}
          <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
            <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-extrabold text-slate-800">
                2. Detalle de Cuentas Solicitadas ({itemsDraft.length} fila{itemsDraft.length === 1 ? '' : 's'})
              </div>
              <button
                type="button"
                onClick={addDraftRow}
                className="px-3 py-1.5 rounded-lg bg-[#016098] hover:bg-[#024a8d] text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Agregar Fila Manual</span>
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="py-2.5 px-3">#</th>
                    <th className="py-2.5 px-3">Dos Nombres *</th>
                    <th className="py-2.5 px-3">Dos Apellidos *</th>
                    <th className="py-2.5 px-3">Cargo / Puesto</th>
                    <th className="py-2.5 px-3">Observación</th>
                    <th className="py-2.5 px-3 text-center">Quitar</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {itemsDraft.map((row, idx) => (
                    <tr key={idx} className="hover:bg-slate-50/50">
                      <td className="py-2 px-3 font-mono text-slate-400">{idx + 1}</td>
                      <td className="py-2 px-2">
                        <input
                          type="text"
                          required
                          value={row.nombres}
                          onChange={(e) => updateDraftRow(idx, 'nombres', e.target.value)}
                          placeholder="JUAN CARLOS"
                          className="w-full min-w-[160px] rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs uppercase"
                        />
                      </td>
                      <td className="py-2 px-2">
                        <input
                          type="text"
                          required
                          value={row.apellidos}
                          onChange={(e) => updateDraftRow(idx, 'apellidos', e.target.value)}
                          placeholder="PEREZ SOTO"
                          className="w-full min-w-[160px] rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs uppercase"
                        />
                      </td>
                      <td className="py-2 px-2">
                        <input
                          type="text"
                          value={row.cargo}
                          onChange={(e) => updateDraftRow(idx, 'cargo', e.target.value)}
                          placeholder="Cirujano Dentista / TENS"
                          className="w-full min-w-[170px] rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                        />
                      </td>
                      <td className="py-2 px-2">
                        <input
                          type="text"
                          value={row.observacion}
                          onChange={(e) => updateDraftRow(idx, 'observacion', e.target.value)}
                          placeholder="Opcional"
                          className="w-full min-w-[160px] rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                        />
                      </td>
                      <td className="py-2 px-2 text-center">
                        <button
                          type="button"
                          onClick={() => removeDraftRow(idx)}
                          className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 cursor-pointer"
                          title="Eliminar fila"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="p-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between">
              <span className="text-[11px] text-slate-500">
                El correo institucional <code>@cmds-salud.cl</code> se genera automáticamente sin duplicados al enviar la solicitud.
              </span>
              <button
                type="submit"
                disabled={submitting || !dbConnected}
                className="px-5 py-2.5 rounded-xl bg-[#016098] hover:bg-[#024a8d] text-white text-xs font-extrabold inline-flex items-center gap-2 shadow cursor-pointer disabled:opacity-60"
              >
                <Send className="w-4 h-4" />
                <span>{submitting ? 'Enviando...' : `Enviar Solicitud a Dirección de Salud (${itemsDraft.length})`}</span>
              </button>
            </div>
          </div>
        </form>
          )}

          {/* FORMULARIO B: LIBERACIÓN DE LICENCIA (RETENCIÓN 5 AÑOS) */}
          {tipoNuevaSol === 'LIBERACION' && (
            <form onSubmit={handleEnviarLiberacion} className="space-y-5">
              <div className="p-4 rounded-2xl bg-amber-50 border border-amber-300 text-xs text-amber-950 flex items-start gap-2.5">
                <Archive className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <strong>Política de Retención de 5 Años:</strong> Al aprobar y ejecutar una liberación, la cuenta{' '}
                  <strong>NO se elimina de Microsoft 365</strong>. TI bloquea el inicio de sesión, convierte el buzón a compartido (resguardo 5 años sin costo de licencia) y libera la licencia para otro funcionario. Todo queda registrado en el{' '}
                  <strong>Repositorio Liberadas 5A</strong>.
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="bg-white p-5 rounded-2xl shadow-sm border border-slate-200 space-y-3">
                  <h2 className="text-sm font-extrabold text-amber-900">1. Establecimiento y Observación</h2>
                  {user?.rol_acceso === 'SOLICITANTE_SALUD' ? (
                    <div className="w-full rounded-xl border border-amber-300 bg-amber-50/70 px-3.5 py-2.5 text-xs font-extrabold text-amber-950 flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2">
                        <Building2 className="w-4 h-4 text-amber-700 shrink-0" />
                        {establecimientoAsignado
                          ? `[${establecimientoAsignado.codigo_unidad}] ${establecimientoAsignado.nombre}`
                          : 'Establecimiento asignado a tu cuenta'}
                      </span>
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-200/80 text-amber-900">Fijo</span>
                    </div>
                  ) : (
                    <select
                      required
                      value={estSeleccionado}
                      onChange={(e) => setEstSeleccionado(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold text-slate-800"
                    >
                      <option value="">-- Seleccione CESFAM / Unidad de Salud --</option>
                      {establecimientosSalud.map((est) => (
                        <option key={est.id} value={est.id}>
                          [{est.codigo_unidad}] {est.nombre}
                        </option>
                      ))}
                    </select>
                  )}
                  <input
                    type="text"
                    value={obsSolicitante}
                    onChange={(e) => setObsSolicitante(e.target.value)}
                    placeholder="Observación general de la solicitud de liberación (opcional)"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>

                <div className="bg-white p-5 rounded-2xl shadow-sm border border-slate-200 space-y-3">
                  <h2 className="text-sm font-extrabold text-amber-900 flex items-center gap-1.5">
                    <Search className="w-4 h-4 text-amber-600" />
                    <span>2. Buscar Funcionarios Activos para Liberar</span>
                  </h2>
                  <input
                    type="text"
                    value={searchFuncQ}
                    onChange={(e) => setSearchFuncQ(e.target.value)}
                    placeholder="Escribe nombre, correo @cmds-salud.cl o cargo..."
                    className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                  <div className="max-h-52 overflow-y-auto border border-slate-200 rounded-xl divide-y divide-slate-100">
                    {searchFuncLoading ? (
                      <div className="p-4 text-center text-xs text-slate-500">Buscando funcionarios...</div>
                    ) : searchFuncResults.length === 0 ? (
                      <div className="p-4 text-center text-xs text-slate-500">
                        Sin coincidencias de cuentas activas.
                      </div>
                    ) : (
                      searchFuncResults.map((f) => {
                        const yaAgregado = itemsLiberacion.some((x) => x.usuario_m365_id === f.id);
                        return (
                          <div key={f.id} className="px-3 py-2 flex items-center justify-between gap-2 text-xs hover:bg-amber-50/50">
                            <div className="min-w-0">
                              <div className="font-bold text-slate-800 truncate">{f.nombre_completo}</div>
                              <div className="text-[11px] text-slate-500 truncate">
                                <span className="font-mono text-[#016098]">{f.email}</span> · {f.licencia_actual} · {f.establecimiento_nombre}
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={yaAgregado}
                              onClick={() => agregarALiberacion(f)}
                              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold shrink-0 cursor-pointer ${
                                yaAgregado
                                  ? 'bg-emerald-100 text-emerald-800 cursor-default'
                                  : 'bg-amber-600 hover:bg-amber-700 text-white'
                              }`}
                            >
                              {yaAgregado ? 'Agregado ✓' : '+ Agregar'}
                            </button>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>

              {/* Carrito de cuentas a liberar */}
              <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
                <div className="px-5 py-3.5 bg-amber-50 border-b border-amber-200 text-xs font-extrabold text-amber-950">
                  3. Funcionarios Seleccionados para Liberación de Licencia ({itemsLiberacion.length})
                </div>
                {itemsLiberacion.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-500">
                    Busca y presiona <strong>+ Agregar</strong> en los funcionarios cuya cuenta deseas desactivar y liberar licencia.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200">
                        <tr>
                          <th className="py-2.5 px-3">#</th>
                          <th className="py-2.5 px-3">Funcionario / Correo</th>
                          <th className="py-2.5 px-3">Licencia Actual</th>
                          <th className="py-2.5 px-3">Motivo de Liberación</th>
                          <th className="py-2.5 px-3 text-center">Buzón Compartido (5A)</th>
                          <th className="py-2.5 px-3 text-center">Quitar</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {itemsLiberacion.map((it, idx) => (
                          <tr key={it.usuario_m365_id}>
                            <td className="py-2 px-3 font-mono text-slate-400">{idx + 1}</td>
                            <td className="py-2 px-3">
                              <div className="font-bold text-slate-800">{it.nombre_completo}</div>
                              <div className="text-[11px] font-mono text-[#016098]">{it.email}</div>
                            </td>
                            <td className="py-2 px-3 font-semibold text-slate-700">{it.licencia_actual}</td>
                            <td className="py-2 px-3">
                              <select
                                value={MOTIVOS_LIBERACION.includes(it.motivo_solicitud) ? it.motivo_solicitud : 'Otro motivo'}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setItemsLiberacion((prev) =>
                                    prev.map((row, i) => (i === idx ? { ...row, motivo_solicitud: val } : row))
                                  );
                                }}
                                className="rounded-lg border border-slate-300 px-2 py-1 text-xs w-56"
                              >
                                {MOTIVOS_LIBERACION.map((m) => (
                                  <option key={m} value={m}>
                                    {m}
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="py-2 px-3 text-center">
                              <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-amber-900 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={it.convertir_buzon_compartido}
                                  onChange={(e) =>
                                    setItemsLiberacion((prev) =>
                                      prev.map((row, i) =>
                                        i === idx ? { ...row, convertir_buzon_compartido: e.target.checked } : row
                                      )
                                    )
                                  }
                                />
                                <span>Sí (Recomendado)</span>
                              </label>
                            </td>
                            <td className="py-2 px-3 text-center">
                              <button
                                type="button"
                                onClick={() => setItemsLiberacion((prev) => prev.filter((_, i) => i !== idx))}
                                className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <div className="p-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-500">
                    Flujo: Establecimiento solicita → Dirección de Salud aprueba → TI libera licencia en M365 y registra en Repositorio 5 Años.
                  </span>
                  <button
                    type="submit"
                    disabled={submitting || !dbConnected || itemsLiberacion.length === 0}
                    className="px-5 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-extrabold inline-flex items-center gap-2 shadow cursor-pointer disabled:opacity-50"
                  >
                    <Send className="w-4 h-4" />
                    <span>{submitting ? 'Enviando...' : `Enviar Solicitud de Liberación (${itemsLiberacion.length})`}</span>
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* FORMULARIO C: TRASLADO DE ESTABLECIMIENTO */}
          {tipoNuevaSol === 'TRASLADO' && (
            <form onSubmit={handleEnviarTraslado} className="space-y-5">
              <div className="p-4 rounded-2xl bg-violet-50 border border-violet-200 text-xs text-violet-950 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <ArrowRightLeft className="w-4 h-4 text-violet-700 shrink-0 mt-0.5" />
                  <div>
                    <strong>Traslado con continuidad de cuenta y licencia:</strong> El funcionario mantiene su mismo correo{' '}
                    <code>@cmds-salud.cl</code> y su licencia activa; solo se actualiza su establecimiento/departamento en el sistema y en Microsoft 365.
                  </div>
                </div>
                {user?.rol_acceso === 'ADMIN_SISTEMA' && (
                  <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-white border border-violet-300 font-extrabold text-violet-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={ejecucionDirectaTraslado}
                      onChange={(e) => setEjecucionDirectaTraslado(e.target.checked)}
                    />
                    <span>Ejecutar Traslado Directo (Admin TI, sin espera de aprobación)</span>
                  </label>
                )}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="bg-white p-5 rounded-2xl shadow-sm border border-slate-200 space-y-3">
                  <h2 className="text-sm font-extrabold text-violet-900">1. Modalidad de Traslado</h2>
                  <div className="flex flex-wrap gap-2">
                    {user?.rol_acceso === 'SOLICITANTE_SALUD' ? (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setModoTraslado('SALIDA');
                            setSearchFuncQ('');
                          }}
                          className={`px-3 py-2 rounded-xl text-xs font-extrabold border cursor-pointer ${
                            modoTraslado === 'SALIDA'
                              ? 'bg-violet-700 text-white border-violet-700'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-violet-50'
                          }`}
                        >
                          Salida (desde mi CESFAM hacia otro)
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setModoTraslado('RECEPCION');
                            setSearchFuncQ('');
                          }}
                          className={`px-3 py-2 rounded-xl text-xs font-extrabold border cursor-pointer ${
                            modoTraslado === 'RECEPCION'
                              ? 'bg-violet-700 text-white border-violet-700'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-violet-50'
                          }`}
                        >
                          Recepción (traer desde otro CESFAM al mío)
                        </button>
                      </>
                    ) : (
                      <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 w-full">
                        Como administrador / Dirección de Salud puedes buscar funcionarios de <strong>cualquier establecimiento de Salud</strong> y asignar su nuevo CESFAM de destino.
                      </div>
                    )}
                  </div>
                  <input
                    type="text"
                    value={obsSolicitante}
                    onChange={(e) => setObsSolicitante(e.target.value)}
                    placeholder="Observación general del traslado (opcional, ej: Resolución N°...)"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>

                <div className="bg-white p-5 rounded-2xl shadow-sm border border-slate-200 space-y-3">
                  <h2 className="text-sm font-extrabold text-violet-900 flex items-center gap-1.5">
                    <Search className="w-4 h-4 text-violet-600" />
                    <span>2. Buscar Funcionarios Activos para Trasladar</span>
                  </h2>
                  <input
                    type="text"
                    value={searchFuncQ}
                    onChange={(e) => setSearchFuncQ(e.target.value)}
                    placeholder="Buscar por nombre, correo, cargo o CESFAM actual..."
                    className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-violet-500"
                  />
                  <div className="max-h-52 overflow-y-auto border border-slate-200 rounded-xl divide-y divide-slate-100">
                    {searchFuncLoading ? (
                      <div className="p-4 text-center text-xs text-slate-500">Buscando funcionarios...</div>
                    ) : searchFuncResults.length === 0 ? (
                      <div className="p-4 text-center text-xs text-slate-500">Sin coincidencias.</div>
                    ) : (
                      searchFuncResults.map((f) => {
                        const yaAgregado = itemsTraslado.some((x) => x.usuario_m365_id === f.id);
                        return (
                          <div key={f.id} className="px-3 py-2 flex items-center justify-between gap-2 text-xs hover:bg-violet-50/50">
                            <div className="min-w-0">
                              <div className="font-bold text-slate-800 truncate">{f.nombre_completo}</div>
                              <div className="text-[11px] text-slate-500 truncate">
                                <span className="font-mono text-[#016098]">{f.email}</span> · Actual: <strong>{f.establecimiento_nombre}</strong> · {f.licencia_actual}
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={yaAgregado}
                              onClick={() => agregarATraslado(f)}
                              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold shrink-0 cursor-pointer ${
                                yaAgregado
                                  ? 'bg-emerald-100 text-emerald-800 cursor-default'
                                  : 'bg-violet-700 hover:bg-violet-800 text-white'
                              }`}
                            >
                              {yaAgregado ? 'Agregado ✓' : '+ Agregar'}
                            </button>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>

              {/* Carrito de traslados */}
              <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
                <div className="px-5 py-3.5 bg-violet-50 border-b border-violet-200 text-xs font-extrabold text-violet-950">
                  3. Funcionarios a Trasladar ({itemsTraslado.length})
                </div>
                {itemsTraslado.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-500">
                    Busca y presiona <strong>+ Agregar</strong> en los funcionarios que cambian de establecimiento.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200">
                        <tr>
                          <th className="py-2.5 px-3">#</th>
                          <th className="py-2.5 px-3">Funcionario / Correo</th>
                          <th className="py-2.5 px-3">Establecimiento Origen</th>
                          <th className="py-2.5 px-3">Establecimiento Destino *</th>
                          <th className="py-2.5 px-3">Licencia Conservada</th>
                          <th className="py-2.5 px-3">Motivo</th>
                          <th className="py-2.5 px-3 text-center">Quitar</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {itemsTraslado.map((it, idx) => (
                          <tr key={it.usuario_m365_id}>
                            <td className="py-2 px-3 font-mono text-slate-400">{idx + 1}</td>
                            <td className="py-2 px-3">
                              <div className="font-bold text-slate-800">{it.nombre_completo}</div>
                              <div className="text-[11px] font-mono text-[#016098]">{it.email}</div>
                            </td>
                            <td className="py-2 px-3 text-slate-600 font-semibold">{it.establecimiento_origen_nombre}</td>
                            <td className="py-2 px-3">
                              {user?.rol_acceso === 'SOLICITANTE_SALUD' && modoTraslado === 'RECEPCION' && establecimientoAsignado ? (
                                <span className="px-2.5 py-1 rounded-lg bg-violet-100 text-violet-900 font-extrabold text-[11px]">
                                  {establecimientoAsignado.nombre} (Mi CESFAM)
                                </span>
                              ) : (
                                <select
                                  required
                                  value={it.establecimiento_destino_id}
                                  onChange={(e) =>
                                    setItemsTraslado((prev) =>
                                      prev.map((row, i) =>
                                        i === idx ? { ...row, establecimiento_destino_id: e.target.value } : row
                                      )
                                    )
                                  }
                                  className="rounded-lg border border-violet-300 px-2 py-1 text-xs font-bold text-slate-800 w-56"
                                >
                                  <option value="">-- Elegir CESFAM Destino --</option>
                                  {establecimientosSalud
                                    .filter((e) => Number(e.id) !== Number(it.establecimiento_origen_id))
                                    .map((est) => (
                                      <option key={est.id} value={est.id}>
                                        [{est.codigo_unidad}] {est.nombre}
                                      </option>
                                    ))}
                                </select>
                              )}
                            </td>
                            <td className="py-2 px-3 font-semibold text-emerald-800">{it.licencia_actual}</td>
                            <td className="py-2 px-3">
                              <input
                                type="text"
                                value={it.motivo_solicitud}
                                onChange={(e) =>
                                  setItemsTraslado((prev) =>
                                    prev.map((row, i) => (i === idx ? { ...row, motivo_solicitud: e.target.value } : row))
                                  )
                                }
                                className="rounded-lg border border-slate-300 px-2 py-1 text-xs w-44"
                              />
                            </td>
                            <td className="py-2 px-3 text-center">
                              <button
                                type="button"
                                onClick={() => setItemsTraslado((prev) => prev.filter((_, i) => i !== idx))}
                                className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <div className="p-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-500">
                    {ejecucionDirectaTraslado
                      ? 'Se actualizará el establecimiento de inmediato en PostgreSQL y quedará disponible el script .ps1 para M365.'
                      : 'Flujo: Solicitud → Dirección de Salud aprueba → TI ejecuta actualización en M365 y sistema.'}
                  </span>
                  <button
                    type="submit"
                    disabled={submitting || !dbConnected || itemsTraslado.length === 0}
                    className="px-5 py-2.5 rounded-xl bg-violet-700 hover:bg-violet-800 text-white text-xs font-extrabold inline-flex items-center gap-2 shadow cursor-pointer disabled:opacity-50"
                  >
                    <Send className="w-4 h-4" />
                    <span>
                      {submitting
                        ? 'Procesando...'
                        : ejecucionDirectaTraslado
                        ? `Ejecutar Traslado Directo (${itemsTraslado.length})`
                        : `Enviar Solicitud de Traslado (${itemsTraslado.length})`}
                    </span>
                  </button>
                </div>
              </div>
            </form>
          )}
        </div>
      )}

      {/* =====================================================================
          PESTAÑA 3: REPOSITORIO DE CUENTAS LIBERADAS (RETENCIÓN 5 AÑOS)
      ===================================================================== */}
      {activeTab === 'REPOSITORIO' &&
        (() => {
          const repoFiltrado = repoLiberadas.filter((r) => {
            if (!repoSearch.trim()) return true;
            const q = repoSearch.trim().toLowerCase();
            return (
              String(r.codigo_solicitud || '').toLowerCase().includes(q) ||
              String(r.establecimiento_nombre || '').toLowerCase().includes(q) ||
              String(r.nombre_completo || '').toLowerCase().includes(q) ||
              String(r.email || '').toLowerCase().includes(q) ||
              String(r.motivo_liberacion || '').toLowerCase().includes(q)
            );
          });

          return (
            <div className="bg-white rounded-2xl shadow-sm border border-amber-200 overflow-hidden">
              <div className="p-4 bg-amber-50 border-b border-amber-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-extrabold text-amber-950 flex items-center gap-1.5">
                    <Archive className="w-4 h-4 text-amber-700" />
                    <span>Repositorio de Cuentas Liberadas — Retención Obligatoria 5 Años</span>
                  </h2>
                  <p className="text-[11px] text-amber-800 mt-0.5">
                    Trazabilidad histórica de cuentas desactivadas cuya licencia fue liberada. Estas cuentas permanecen en Microsoft 365 sin eliminar durante 5 años.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={repoSearch}
                    onChange={(e) => setRepoSearch(e.target.value)}
                    placeholder="Buscar funcionario, correo, CESFAM o código..."
                    className="rounded-xl border border-amber-300 bg-white px-3 py-1.5 text-xs w-64"
                  />
                  <button
                    type="button"
                    onClick={exportarRepositorioExcel}
                    className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Excel</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => imprimirRepositorioPdf(repoFiltrado)}
                    className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-900 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>PDF</span>
                  </button>
                </div>
              </div>

              {repoLoading ? (
                <div className="p-10 text-center text-xs text-slate-500">Cargando repositorio...</div>
              ) : repoFiltrado.length === 0 ? (
                <div className="p-12 text-center text-xs text-slate-500">
                  Aún no hay cuentas registradas en el repositorio de liberaciones.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200">
                      <tr>
                        <th className="py-2.5 px-3">Solicitud</th>
                        <th className="py-2.5 px-3">Establecimiento</th>
                        <th className="py-2.5 px-3">Funcionario / Correo</th>
                        <th className="py-2.5 px-3">Licencia Liberada</th>
                        <th className="py-2.5 px-3">Motivo</th>
                        <th className="py-2.5 px-3 text-center">Buzón 5A</th>
                        <th className="py-2.5 px-3">Liberación</th>
                        <th className="py-2.5 px-3">Retención Hasta</th>
                        <th className="py-2.5 px-3">Aprobó / Ejecutó TI</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {repoFiltrado.map((r) => (
                        <tr key={r.id} className="hover:bg-amber-50/40">
                          <td className="py-2.5 px-3 font-mono font-bold text-amber-900">{r.codigo_solicitud}</td>
                          <td className="py-2.5 px-3 font-semibold text-slate-800">{r.establecimiento_nombre}</td>
                          <td className="py-2.5 px-3">
                            <div className="font-bold text-slate-800">{r.nombre_completo}</div>
                            <div className="text-[11px] font-mono text-[#016098]">{r.email}</div>
                          </td>
                          <td className="py-2.5 px-3 font-semibold text-slate-700">{r.licencia_liberada || '-'}</td>
                          <td className="py-2.5 px-3 text-slate-600">{r.motivo_liberacion || '-'}</td>
                          <td className="py-2.5 px-3 text-center">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                                r.convertido_buzon_compartido
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-slate-100 text-slate-600'
                              }`}
                            >
                              {r.convertido_buzon_compartido ? 'Compartido' : 'Solo Bloq.'}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-slate-600">
                            {r.fecha_liberacion ? new Date(r.fecha_liberacion).toLocaleDateString('es-CL') : '-'}
                          </td>
                          <td className="py-2.5 px-3 font-extrabold text-amber-900">
                            {r.fecha_retencion_hasta ? new Date(r.fecha_retencion_hasta).toLocaleDateString('es-CL') : '-'}
                          </td>
                          <td className="py-2.5 px-3 text-[11px] text-slate-600">
                            <div>Apr: {r.aprobador_nombre || '-'}</div>
                            <div>TI: {r.ejecutor_ti_nombre || '-'}</div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
        })()}

      {/* =====================================================================
          MODAL DETALLE / APROBACIÓN DIRECCIÓN SALUD / EJECUCIÓN TI
      ===================================================================== */}
      {selectedSol &&
        (() => {
          const tipoSol = String(selectedSol.tipo_solicitud || 'CREACION').toUpperCase();
          const tipoBadge = getTipoBadge(tipoSol);
          return (
        <div className="fixed inset-0 bg-slate-950/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-5xl w-full max-h-[92vh] flex flex-col overflow-hidden border border-slate-200">
            <div className={`px-6 py-4 ${tipoBadge.headerBg} text-white flex items-center justify-between`}>
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-mono text-white/80">{selectedSol.codigo_solicitud}</span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-white/20 text-white">
                    {tipoBadge.label}
                  </span>
                </div>
                <h3 className="text-base font-extrabold mt-0.5">
                  {selectedSol.establecimiento_nombre} — {selectedSol.total_items} funcionario(s)
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedSol(null)}
                className="text-white/80 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-5 overflow-y-auto">
              {/* Metadatos */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs bg-slate-50 p-4 rounded-xl border border-slate-200">
                <div>
                  <span className="text-[10px] font-bold uppercase text-slate-500">Solicitado por</span>
                  <div className="font-bold text-slate-800">{selectedSol.solicitante_nombre}</div>
                  <div className="text-[11px] text-slate-500">{new Date(selectedSol.created_at).toLocaleString('es-CL')}</div>
                  {selectedSol.observacion_solicitante && (
                    <div className="text-[11px] italic text-slate-600 mt-1">"{selectedSol.observacion_solicitante}"</div>
                  )}
                </div>

                <div>
                  <span className="text-[10px] font-bold uppercase text-slate-500">Revisión Dirección de Salud</span>
                  <div className="font-bold text-slate-800">
                    {selectedSol.aprobador_nombre || 'Pendiente de revisión'}
                  </div>
                  {selectedSol.fecha_aprobacion && (
                    <div className="text-[11px] text-slate-500">
                      {new Date(selectedSol.fecha_aprobacion).toLocaleString('es-CL')}
                    </div>
                  )}
                  {selectedSol.observacion_aprobacion && (
                    <div className="text-[11px] italic text-slate-600 mt-1">"{selectedSol.observacion_aprobacion}"</div>
                  )}
                </div>

                <div>
                  <span className="text-[10px] font-bold uppercase text-slate-500">Ejecución TI (Microsoft 365)</span>
                  <div className="font-bold text-slate-800">
                    {selectedSol.ejecutor_ti_nombre || 'Pendiente de carga en M365'}
                  </div>
                  {selectedSol.fecha_ejecucion_ti && (
                    <div className="text-[11px] text-slate-500">
                      {new Date(selectedSol.fecha_ejecucion_ti).toLocaleString('es-CL')}
                    </div>
                  )}
                  {selectedSol.observacion_ti && (
                    <div className="text-[11px] italic text-slate-600 mt-1">"{selectedSol.observacion_ti}"</div>
                  )}
                </div>
              </div>

              {/* PANEL TI PARA LIBERACIÓN O TRASLADO: SCRIPT POWERSHELL (.ps1) + MARCAR COMPLETADA */}
              {(selectedSol.estado === 'APROBADA_SALUD' || selectedSol.estado === 'COMPLETADA') &&
                permisos.puede_exportar_ti &&
                tipoSol !== 'CREACION' && (
                  <div
                    className={`p-4 rounded-2xl border-2 space-y-3 ${
                      tipoSol === 'LIBERACION'
                        ? 'bg-amber-50 border-amber-300'
                        : 'bg-violet-50 border-violet-300'
                    }`}
                  >
                    <div
                      className={`flex items-center gap-2 font-extrabold text-sm ${
                        tipoSol === 'LIBERACION' ? 'text-amber-950' : 'text-violet-950'
                      }`}
                    >
                      <Terminal className="w-4 h-4" />
                      <span>
                        {tipoSol === 'LIBERACION'
                          ? 'Panel TI — Liberación de Licencias en Microsoft 365 (Retención 5 Años)'
                          : 'Panel TI — Actualización de Establecimiento en Microsoft 365'}
                      </span>
                    </div>
                    <p className="text-xs text-slate-700">
                      {tipoSol === 'LIBERACION'
                        ? '1. Descarga y ejecuta el script PowerShell oficial en tu estación TI (Fase 1 convierte a Buzón Compartido en Exchange Online sin eliminar la cuenta; Fase 2 bloquea el inicio de sesión y remueve la licencia en Microsoft Graph). 2. Luego presiona "Marcar Liberación Completada" para registrar el respaldo de 5 años en el Repositorio y notificar al Director.'
                        : '1. Descarga y ejecuta el script PowerShell para actualizar Department y OfficeLocation en Microsoft Entra ID (la cuenta conserva su correo y licencia). 2. Luego presiona "Marcar Traslado Completado" para actualizar el establecimiento en el sistema y notificar por correo.'}
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => descargarScriptPs1(selectedSol)}
                        className={`px-4 py-2 rounded-xl text-white text-xs font-extrabold inline-flex items-center gap-1.5 shadow cursor-pointer ${
                          tipoSol === 'LIBERACION'
                            ? 'bg-amber-700 hover:bg-amber-800'
                            : 'bg-violet-700 hover:bg-violet-800'
                        }`}
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>
                          {tipoSol === 'LIBERACION'
                            ? 'Descargar Script PowerShell de Liberación (.ps1)'
                            : 'Descargar Script PowerShell de Traslado (.ps1)'}
                        </span>
                      </button>
                    </div>

                    {selectedSol.estado === 'APROBADA_SALUD' && (
                      <div className="pt-3 border-t border-slate-200/80 flex flex-col sm:flex-row gap-2 items-center">
                        <input
                          type="text"
                          value={obsTi}
                          onChange={(e) => setObsTi(e.target.value)}
                          placeholder="Observación de ejecución TI (opcional)"
                          className="flex-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs"
                        />
                        <button
                          type="button"
                          disabled={processingAction}
                          onClick={handleCompletarTi}
                          className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold inline-flex items-center gap-1.5 shadow cursor-pointer shrink-0 disabled:opacity-50"
                        >
                          <CheckCircle2 className="w-4 h-4" />
                          <span>
                            {processingAction
                              ? 'Procesando...'
                              : tipoSol === 'LIBERACION'
                              ? 'Marcar Liberación Completada (Repositorio 5A + Correo)'
                              : 'Marcar Traslado Completado (Actualizar BD + Correo)'}
                          </span>
                        </button>
                      </div>
                    )}
                  </div>
                )}

              {/* PANEL TI: ASIGNACIÓN DE LICENCIAS + DESCARGA CSV OFICIAL MICROSOFT 365 */}
              {(selectedSol.estado === 'APROBADA_SALUD' || selectedSol.estado === 'COMPLETADA') &&
                permisos.puede_exportar_ti &&
                tipoSol === 'CREACION' &&
                (() => {
                  const aprobItems = (selectedSol.items || []).filter(
                    (it: any) => it.estado_item === 'APROBADO' || it.estado_item === 'CREADO_M365'
                  );
                  const liveCounts = { O365_E3: 0, O365_E1: 0, M365_BUSINESS_BASIC: 0, SIN_ASIGNAR: 0 };
                  for (const it of aprobItems) {
                    const l =
                      selectedSol.estado === 'APROBADA_SALUD'
                        ? revItems[it.id]?.licencia_aprobada || ''
                        : it.licencia_aprobada || '';
                    if (l === 'O365_E3' || l === 'O365_E1' || l === 'M365_BUSINESS_BASIC') liveCounts[l]++;
                    else liveCounts.SIN_ASIGNAR++;
                  }

                  return (
                    <div className="p-4 rounded-2xl bg-blue-50 border-2 border-[#016098]/30 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-[#016098] font-extrabold text-sm">
                          <FileSpreadsheet className="w-4 h-4" />
                          <span>Panel TI — Asignación de Licencias y Descarga CSV Microsoft 365</span>
                        </div>
                        {selectedSol.estado === 'APROBADA_SALUD' && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[11px] font-bold text-slate-600">Asignar a todos:</span>
                            <button
                              type="button"
                              onClick={() => asignarLicenciaATodosTi('O365_E3')}
                              className="px-2.5 py-1 rounded-lg bg-white hover:bg-blue-100 text-[#016098] border border-blue-300 text-[11px] font-extrabold cursor-pointer"
                            >
                              Todos E3
                            </button>
                            <button
                              type="button"
                              onClick={() => asignarLicenciaATodosTi('O365_E1')}
                              className="px-2.5 py-1 rounded-lg bg-white hover:bg-teal-100 text-teal-800 border border-teal-300 text-[11px] font-extrabold cursor-pointer"
                            >
                              Todos E1
                            </button>
                            <button
                              type="button"
                              onClick={() => asignarLicenciaATodosTi('M365_BUSINESS_BASIC')}
                              className="px-2.5 py-1 rounded-lg bg-white hover:bg-amber-100 text-amber-800 border border-amber-300 text-[11px] font-extrabold cursor-pointer"
                            >
                              Todos Basic
                            </button>
                            <button
                              type="button"
                              disabled={processingAction}
                              onClick={() => guardarLicenciasTi(false)}
                              className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-900 text-white text-[11px] font-extrabold cursor-pointer"
                            >
                              Guardar Licencias
                            </button>
                          </div>
                        )}
                      </div>

                      <p className="text-xs text-slate-700">
                        1. Selecciona la licencia de cada funcionario en la tabla inferior → 2. Descarga los CSV separados por tipo de licencia para subirlos en{' '}
                        <strong>admin.cloud.microsoft → Usuarios activos → Agregar varios usuarios</strong>.
                      </p>

                      <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-950 flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                        <div>
                          <strong>¡Recordatorio importante al importar en Microsoft 365!</strong> Al finalizar la carga en el asistente <em>"Agregar varios usuarios"</em>, recuerda presionar{' '}
                          <strong>"Descargar resultados"</strong> antes de cerrar la ventana — es el <strong>único momento</strong> en que Microsoft entrega el CSV con las contraseñas temporales para subirlo en el paso 3.
                        </div>
                      </div>

                      {liveCounts.SIN_ASIGNAR > 0 && selectedSol.estado === 'APROBADA_SALUD' && (
                        <div className="p-2.5 rounded-xl bg-amber-100 border border-amber-300 text-xs font-bold text-amber-950">
                          ⚠ Hay {liveCounts.SIN_ASIGNAR} cuenta(s) aprobada(s) sin licencia asignada por TI todavía. Asigna su licencia abajo para habilitar su CSV por plan.
                        </div>
                      )}

                      <div className="flex flex-wrap gap-2">
                        {liveCounts.O365_E3 > 0 && (
                          <button
                            type="button"
                            onClick={() => descargarCsvM365(selectedSol, 'O365_E3')}
                            className="px-3.5 py-2 rounded-xl bg-[#016098] hover:bg-[#024a8d] text-white text-xs font-extrabold inline-flex items-center gap-1.5 shadow cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>CSV M365 — Office 365 E3 ({liveCounts.O365_E3})</span>
                          </button>
                        )}
                        {liveCounts.O365_E1 > 0 && (
                          <button
                            type="button"
                            onClick={() => descargarCsvM365(selectedSol, 'O365_E1')}
                            className="px-3.5 py-2 rounded-xl bg-[#39BABD] hover:bg-teal-600 text-white text-xs font-extrabold inline-flex items-center gap-1.5 shadow cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>CSV M365 — Office 365 E1 ({liveCounts.O365_E1})</span>
                          </button>
                        )}
                        {liveCounts.M365_BUSINESS_BASIC > 0 && (
                          <button
                            type="button"
                            onClick={() => descargarCsvM365(selectedSol, 'M365_BUSINESS_BASIC')}
                            className="px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-extrabold inline-flex items-center gap-1.5 shadow cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>CSV M365 — Business Basic ({liveCounts.M365_BUSINESS_BASIC})</span>
                          </button>
                        )}
                        {aprobItems.length > 0 && (
                          <button
                            type="button"
                            onClick={() => descargarCsvM365(selectedSol, 'TODAS')}
                            className="px-3.5 py-2 rounded-xl bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>CSV Todo Junto ({aprobItems.length})</span>
                          </button>
                        )}
                      </div>

                      {/* Paso Final TI: Subir 1 o varios CSV Resultados de Microsoft 365 (E3 + E1 + Basic) -> Une en 1 Excel + Envío Automático desde informatica@cmds.cl */}
                      <div className="pt-3 border-t border-blue-200 space-y-2.5">
                        <div className="text-xs font-extrabold text-[#016098] flex items-center justify-between flex-wrap gap-1">
                          <span>
                            3. Entrega de Credenciales al Director (puedes subir varios CSV de resultados M365 y el sistema los une en 1 solo Excel)
                          </span>
                          <span className="text-[10px] font-mono bg-white px-2 py-0.5 rounded border border-blue-200 text-slate-600">
                            Remitente: informatica@cmds.cl
                          </span>
                        </div>

                        {modalFeedback && (
                          <div
                            className={`p-3 rounded-xl text-xs font-bold border flex items-start justify-between gap-2 ${
                              modalFeedback.type === 'ok'
                                ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                                : 'bg-rose-50 border-rose-300 text-rose-800'
                            }`}
                          >
                            <span>{modalFeedback.text}</span>
                            <button
                              type="button"
                              onClick={() => setModalFeedback(null)}
                              className="underline shrink-0 cursor-pointer"
                            >
                              Cerrar
                            </button>
                          </div>
                        )}

                        <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                          <label className="px-3 py-2 rounded-xl bg-white hover:bg-blue-100/60 border border-blue-300 text-xs font-bold text-[#016098] inline-flex items-center gap-1.5 cursor-pointer truncate">
                            <Upload className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate">
                              {archivosResultadosM365.length > 0
                                ? `+ Agregar más CSV (${archivosResultadosM365.length} cargado${archivosResultadosM365.length === 1 ? '' : 's'})`
                                : 'Seleccionar CSV(s) resultados M365'}
                            </span>
                            <input
                              type="file"
                              multiple
                              accept=".csv,.xlsx,.xls"
                              onChange={(e) => {
                                const picked = Array.from(e.target.files || []);
                                if (picked.length > 0) {
                                  setArchivosResultadosM365((prev) => {
                                    const existingNames = new Set(prev.map((f) => f.name));
                                    const uniqueNew = picked.filter((f) => !existingNames.has(f.name));
                                    return [...prev, ...uniqueNew];
                                  });
                                }
                                e.target.value = '';
                              }}
                              className="hidden"
                            />
                          </label>
                          <input
                            type="email"
                            value={destinatarioCorreo}
                            onChange={(e) => setDestinatarioCorreo(e.target.value)}
                            placeholder="Correo Director (Para)"
                            className="rounded-xl border border-blue-300 bg-white px-3 py-2 text-xs"
                          />
                          <input
                            type="text"
                            value={ccCorreo}
                            onChange={(e) => setCcCorreo(e.target.value)}
                            placeholder="Copia CC (opcional, separar por coma)"
                            className="rounded-xl border border-blue-300 bg-white px-3 py-2 text-xs"
                          />
                        </div>

                        {archivosResultadosM365.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {archivosResultadosM365.map((f, fIdx) => (
                              <span
                                key={`${f.name}-${fIdx}`}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white border border-blue-200 text-[11px] font-semibold text-slate-700"
                              >
                                <FileSpreadsheet className="w-3 h-3 text-[#016098]" />
                                <span className="max-w-[220px] truncate">{f.name}</span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setArchivosResultadosM365((prev) => prev.filter((_, i) => i !== fIdx))
                                  }
                                  className="text-rose-600 hover:text-rose-800 font-bold cursor-pointer"
                                  title="Quitar archivo"
                                >
                                  ×
                                </button>
                              </span>
                            ))}
                          </div>
                        )}

                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            disabled={sendingResults || archivosResultadosM365.length === 0}
                            onClick={() => handleProcesarResultadosM365(true)}
                            className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold inline-flex items-center gap-1.5 shadow cursor-pointer disabled:opacity-50"
                          >
                            <Send className="w-3.5 h-3.5" />
                            <span>
                              {sendingResults
                                ? 'Uniendo y enviando correo...'
                                : 'Unir CSVs, Enviar Correo al Director y Completar'}
                            </span>
                          </button>
                          <button
                            type="button"
                            disabled={sendingResults || archivosResultadosM365.length === 0}
                            onClick={() => handleProcesarResultadosM365(false)}
                            className="px-3.5 py-2 rounded-xl bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>Solo Unir y Descargar Excel (Vista previa)</span>
                          </button>
                        </div>
                      </div>

                      {selectedSol.estado === 'APROBADA_SALUD' && (
                        <div className="pt-3 border-t border-blue-200 flex flex-col sm:flex-row gap-2 items-center">
                          <input
                            type="text"
                            value={obsTi}
                            onChange={(e) => setObsTi(e.target.value)}
                            placeholder="O cerrar manualmente sin envío automático (observación TI)"
                            className="flex-1 w-full rounded-xl border border-blue-300 bg-white px-3 py-2 text-xs"
                          />
                          <button
                            type="button"
                            disabled={processingAction}
                            onClick={handleCompletarTi}
                            className="px-4 py-2 rounded-xl bg-slate-700 hover:bg-slate-800 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                          >
                            <CheckCircle2 className="w-4 h-4" />
                            <span>Solo Marcar Completada</span>
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })()}

              {/* Tabla de Funcionarios */}
              <div className="border border-slate-200 rounded-xl overflow-x-auto">
                {tipoSol !== 'CREACION' ? (
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200">
                      <tr>
                        <th className="py-2.5 px-3">#</th>
                        <th className="py-2.5 px-3">Funcionario</th>
                        <th className="py-2.5 px-3">Correo (@cmds-salud.cl)</th>
                        {tipoSol === 'TRASLADO' ? (
                          <th className="py-2.5 px-3">Origen → Destino</th>
                        ) : (
                          <th className="py-2.5 px-3">Licencia a Liberar</th>
                        )}
                        <th className="py-2.5 px-3">Motivo</th>
                        {tipoSol === 'LIBERACION' && <th className="py-2.5 px-3 text-center">Buzón 5A</th>}
                        <th className="py-2.5 px-3 text-center">Estado Ítem</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(selectedSol.items || []).map((it: any, idx: number) => {
                        const canEditReview = selectedSol.estado === 'PENDIENTE_APROBACION' && permisos.puede_aprobar;
                        const rv = revItems[it.id];
                        return (
                          <tr key={it.id} className="hover:bg-slate-50/50">
                            <td className="py-2.5 px-3 font-mono text-slate-400">{idx + 1}</td>
                            <td className="py-2.5 px-3">
                              <div className="font-bold text-slate-800">{it.nombre_completo}</div>
                              <div className="text-[11px] text-slate-500">{it.cargo || '-'}</div>
                            </td>
                            <td className="py-2.5 px-3 font-mono text-[#016098] font-semibold">{it.correo_sugerido}</td>
                            {tipoSol === 'TRASLADO' ? (
                              <td className="py-2.5 px-3">
                                <span className="text-slate-600">{it.establecimiento_origen_nombre || '-'}</span>
                                <span className="mx-1.5 font-extrabold text-violet-700">→</span>
                                <span className="font-extrabold text-violet-900">{it.establecimiento_destino_nombre || '-'}</span>
                                <div className="text-[10px] text-emerald-700 font-semibold mt-0.5">
                                  Licencia conservada: {it.licencia_actual || 'Sin licencia'}
                                </div>
                              </td>
                            ) : (
                              <td className="py-2.5 px-3 font-semibold text-amber-900">{it.licencia_actual || 'Sin licencia'}</td>
                            )}
                            <td className="py-2.5 px-3 text-slate-700">{it.motivo_solicitud || it.observacion || '-'}</td>
                            {tipoSol === 'LIBERACION' && (
                              <td className="py-2.5 px-3 text-center">
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                                    it.convertir_buzon_compartido !== false
                                      ? 'bg-emerald-100 text-emerald-800'
                                      : 'bg-slate-100 text-slate-600'
                                  }`}
                                >
                                  {it.convertir_buzon_compartido !== false ? 'Sí (Compartido)' : 'No'}
                                </span>
                              </td>
                            )}
                            <td className="py-2.5 px-3 text-center">
                              {canEditReview ? (
                                <select
                                  value={rv?.estado_item || 'APROBADO'}
                                  onChange={(e) =>
                                    setRevItems((prev) => ({
                                      ...prev,
                                      [it.id]: { ...prev[it.id], estado_item: e.target.value }
                                    }))
                                  }
                                  className={`rounded-full px-2.5 py-0.5 text-[10px] font-extrabold border ${
                                    rv?.estado_item === 'RECHAZADO'
                                      ? 'bg-rose-100 text-rose-800 border-rose-200'
                                      : 'bg-emerald-100 text-emerald-800 border-emerald-200'
                                  }`}
                                >
                                  <option value="APROBADO">APROBADO</option>
                                  <option value="RECHAZADO">RECHAZADO</option>
                                </select>
                              ) : (
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                                    it.estado_item === 'LIBERADO_M365' ||
                                    it.estado_item === 'TRASLADADO_M365' ||
                                    it.estado_item === 'APROBADO'
                                      ? 'bg-emerald-100 text-emerald-800'
                                      : it.estado_item === 'RECHAZADO'
                                      ? 'bg-rose-100 text-rose-800'
                                      : 'bg-amber-100 text-amber-800'
                                  }`}
                                >
                                  {it.estado_item}
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                ) : (
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="py-2.5 px-3">#</th>
                      <th className="py-2.5 px-3">Nombre Completo</th>
                      <th className="py-2.5 px-3">RUT</th>
                      <th className="py-2.5 px-3">Cargo</th>
                      <th className="py-2.5 px-3">Correo (@cmds-salud.cl)</th>
                      {(permisos.puede_exportar_ti || selectedSol.estado === 'COMPLETADA') && (
                        <th className="py-2.5 px-3">Licencia (TI)</th>
                      )}
                      <th className="py-2.5 px-3 text-center">Estado Ítem</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(selectedSol.items || []).map((it: any, idx: number) => {
                      const canEditReview = selectedSol.estado === 'PENDIENTE_APROBACION' && permisos.puede_aprobar;
                      const canEditTiLic =
                        selectedSol.estado === 'APROBADA_SALUD' &&
                        permisos.puede_exportar_ti &&
                        (it.estado_item === 'APROBADO' || it.estado_item === 'CREADO_M365');
                      const rv = revItems[it.id];
                      return (
                        <tr key={it.id} className="hover:bg-slate-50/50">
                          <td className="py-2.5 px-3 font-mono text-slate-400">{idx + 1}</td>
                          <td className="py-2.5 px-3 font-bold text-slate-800">{it.nombre_completo}</td>
                          <td className="py-2.5 px-3 font-mono text-slate-600">{it.rut || '-'}</td>
                          <td className="py-2.5 px-3 text-slate-700">{it.cargo || '-'}</td>
                          <td className="py-2.5 px-3 font-mono">
                            {canEditReview || canEditTiLic ? (
                              <input
                                type="text"
                                value={rv?.correo_sugerido || ''}
                                onChange={(e) =>
                                  setRevItems((prev) => ({
                                    ...prev,
                                    [it.id]: { ...prev[it.id], correo_sugerido: e.target.value }
                                  }))
                                }
                                className="w-52 rounded border border-slate-300 px-2 py-1 text-xs font-mono"
                              />
                            ) : (
                              <span className="text-[#016098] font-semibold">{it.correo_sugerido}</span>
                            )}
                          </td>
                          {(permisos.puede_exportar_ti || selectedSol.estado === 'COMPLETADA') && (
                            <td className="py-2.5 px-3">
                              {canEditTiLic ? (
                                <select
                                  value={rv?.licencia_aprobada || ''}
                                  onChange={(e) =>
                                    setRevItems((prev) => ({
                                      ...prev,
                                      [it.id]: { ...prev[it.id], licencia_aprobada: e.target.value }
                                    }))
                                  }
                                  className={`rounded border px-2 py-1 text-xs font-bold ${
                                    rv?.licencia_aprobada
                                      ? 'border-blue-300 bg-blue-50/60 text-[#016098]'
                                      : 'border-amber-400 bg-amber-50 text-amber-900'
                                  }`}
                                >
                                  <option value="">-- Elegir Licencia --</option>
                                  <option value="O365_E3">Office 365 E3</option>
                                  <option value="O365_E1">Office 365 E1</option>
                                  <option value="M365_BUSINESS_BASIC">Business Basic</option>
                                </select>
                              ) : (
                                <span className="font-bold text-slate-800">
                                  {LIC_LABELS[it.licencia_aprobada] || (
                                    <span className="text-[11px] italic text-slate-400">Por definir TI</span>
                                  )}
                                </span>
                              )}
                            </td>
                          )}
                          <td className="py-2.5 px-3 text-center">
                            {canEditReview ? (
                              <select
                                value={rv?.estado_item || 'APROBADO'}
                                onChange={(e) =>
                                  setRevItems((prev) => ({
                                    ...prev,
                                    [it.id]: { ...prev[it.id], estado_item: e.target.value }
                                  }))
                                }
                                className={`rounded-full px-2.5 py-0.5 text-[10px] font-extrabold border ${
                                  rv?.estado_item === 'RECHAZADO'
                                    ? 'bg-rose-100 text-rose-800 border-rose-200'
                                    : 'bg-emerald-100 text-emerald-800 border-emerald-200'
                                }`}
                              >
                                <option value="APROBADO">APROBADO</option>
                                <option value="RECHAZADO">RECHAZADO</option>
                              </select>
                            ) : (
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                                  it.estado_item === 'CREADO_M365' || it.estado_item === 'APROBADO'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : it.estado_item === 'RECHAZADO'
                                    ? 'bg-rose-100 text-rose-800'
                                    : 'bg-amber-100 text-amber-800'
                                }`}
                              >
                                {it.estado_item}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                )}
              </div>

              {/* ACCIONES DE APROBACIÓN DIRECCIÓN DE SALUD */}
              {selectedSol.estado === 'PENDIENTE_APROBACION' && permisos.puede_aprobar && (
                <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 space-y-3">
                  <div className="text-xs font-extrabold text-amber-900 flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-amber-600" />
                    <span>Resolución Dirección de Salud</span>
                  </div>
                  <input
                    type="text"
                    value={obsAprobacion}
                    onChange={(e) => setObsAprobacion(e.target.value)}
                    placeholder="Observación de aprobación o motivo de rechazo (opcional)"
                    className="w-full rounded-xl border border-amber-300 bg-white px-3 py-2 text-xs"
                  />
                  <div className="flex flex-wrap justify-end gap-2">
                    <button
                      type="button"
                      disabled={processingAction}
                      onClick={() => handleRevisar('RECHAZAR')}
                      className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <XCircle className="w-4 h-4" />
                      <span>Rechazar Solicitud</span>
                    </button>
                    <button
                      type="button"
                      disabled={processingAction}
                      onClick={() => handleRevisar('APROBAR')}
                      className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold inline-flex items-center gap-1.5 shadow cursor-pointer"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>Aprobar Solicitud y Derivar a TI</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
          );
        })()}

      {/* =====================================================================
          MODAL NÓMINA DE FUNCIONARIOS DEL ESTABLECIMIENTO (EXPORTAR EXCEL/PDF + EDITAR CARGO)
      ===================================================================== */}
      {showNominaEstModal &&
        (() => {
          const filtradosNomina = nominaEstUsers.filter((u) => {
            if (!nominaEstSearch.trim()) return true;
            const q = nominaEstSearch.trim().toLowerCase();
            return (
              String(u.nombre_completo || '').toLowerCase().includes(q) ||
              String(u.email || '').toLowerCase().includes(q) ||
              String(u.cargo || '').toLowerCase().includes(q)
            );
          });

          return (
            <div className="fixed inset-0 bg-slate-950/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
              <div className="bg-white rounded-2xl shadow-2xl max-w-5xl w-full max-h-[90vh] flex flex-col overflow-hidden border border-slate-200">
                <div className="px-6 py-4 bg-[#016098] text-white flex items-center justify-between gap-3">
                  <div>
                    <div className="text-[11px] text-blue-200 font-bold uppercase">
                      Nómina de Funcionarios — {resumenEstablecimiento?.nombre || 'Establecimiento Salud'}
                    </div>
                    <h3 className="text-base font-extrabold">
                      {filtradosNomina.length.toLocaleString('es-CL')} funcionario(s) encontrados
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowNominaEstModal(false)}
                    className="text-blue-100 hover:text-white cursor-pointer"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                <div className="p-4 bg-slate-50 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {[
                      { key: 'ACTIVOS', label: 'Activos' },
                      { key: 'E3', label: 'Office 365 E3' },
                      { key: 'E1_BASIC', label: 'E1 + Basic' },
                      { key: 'SIN_LICENCIA', label: 'Sin Licencia' },
                      { key: 'TODAS', label: 'Todas' }
                    ].map((tab) => (
                      <button
                        key={tab.key}
                        type="button"
                        onClick={() => abrirNominaEstablecimiento(tab.key)}
                        className={`px-3 py-1.5 rounded-xl text-[11px] font-bold transition cursor-pointer ${
                          nominaEstFiltro === tab.key
                            ? 'bg-[#016098] text-white shadow-sm'
                            : 'bg-white text-slate-700 border border-slate-300 hover:bg-slate-100'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={nominaEstSearch}
                      onChange={(e) => setNominaEstSearch(e.target.value)}
                      placeholder="Buscar nombre, correo o cargo..."
                      className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs w-56 focus:outline-none focus:ring-2 focus:ring-[#016098]"
                    />
                    <button
                      type="button"
                      onClick={exportarNominaEstExcel}
                      className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Excel</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => imprimirNominaEstPdf(filtradosNomina)}
                      className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-900 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      <span>PDF</span>
                    </button>
                  </div>
                </div>

                <div className="overflow-y-auto flex-1">
                  {nominaEstLoading ? (
                    <div className="p-10 text-center text-xs text-slate-500">Cargando funcionarios...</div>
                  ) : filtradosNomina.length === 0 ? (
                    <div className="p-10 text-center text-xs text-slate-500">
                      No hay funcionarios para el filtro seleccionado.
                    </div>
                  ) : (
                    <table className="w-full text-left text-xs">
                      <thead className="sticky top-0 bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200">
                        <tr>
                          <th className="py-2.5 px-3">#</th>
                          <th className="py-2.5 px-3">Funcionario</th>
                          <th className="py-2.5 px-3">Correo M365</th>
                          <th className="py-2.5 px-3">Cargo (Editable)</th>
                          <th className="py-2.5 px-3">Licencia</th>
                          <th className="py-2.5 px-3 text-center">Estado</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filtradosNomina.map((u, idx) => (
                          <tr key={u.id} className="hover:bg-slate-50/70">
                            <td className="py-2.5 px-3 font-mono text-slate-400">{idx + 1}</td>
                            <td className="py-2.5 px-3 font-bold text-slate-800">{u.nombre_completo}</td>
                            <td className="py-2.5 px-3 font-mono text-[#016098]">{u.email}</td>
                            <td className="py-2.5 px-3">
                              {editingCargoId === u.id ? (
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <select
                                    value={editingCargoCustom ? '__OTRO__' : CARGOS_SALUD_OFICIALES.includes(editingCargoVal) ? editingCargoVal : '__OTRO__'}
                                    onChange={(e) => {
                                      if (e.target.value === '__OTRO__') {
                                        setEditingCargoCustom(true);
                                      } else {
                                        setEditingCargoCustom(false);
                                        setEditingCargoVal(e.target.value);
                                      }
                                    }}
                                    className="rounded-lg border border-[#016098] bg-white px-2 py-1 text-xs font-semibold text-slate-800 max-w-[190px]"
                                  >
                                    <option value="">-- Seleccione Cargo --</option>
                                    {CARGOS_SALUD_OFICIALES.map((c) => (
                                      <option key={c} value={c}>
                                        {c}
                                      </option>
                                    ))}
                                    <option value="__OTRO__">Otro (escribir manual)...</option>
                                  </select>
                                  {(editingCargoCustom || (editingCargoVal && !CARGOS_SALUD_OFICIALES.includes(editingCargoVal))) && (
                                    <input
                                      type="text"
                                      value={editingCargoVal}
                                      onChange={(e) => setEditingCargoVal(e.target.value)}
                                      placeholder="Escribe cargo..."
                                      className="rounded-lg border border-slate-300 px-2 py-1 text-xs w-36"
                                      autoFocus
                                    />
                                  )}
                                  <button
                                    type="button"
                                    disabled={savingCargoId === u.id}
                                    onClick={() => handleGuardarCargoEst(u.id)}
                                    className="px-2 py-1 rounded-lg bg-emerald-600 text-white text-[10px] font-bold cursor-pointer"
                                  >
                                    Guardar
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingCargoId(null);
                                      setEditingCargoCustom(false);
                                    }}
                                    className="px-2 py-1 rounded-lg bg-slate-200 text-slate-700 text-[10px] font-bold cursor-pointer"
                                  >
                                    ×
                                  </button>
                                </div>
                              ) : (
                                <div className="flex items-center gap-2">
                                  <span className="text-slate-700">{u.cargo || <em className="text-slate-400">Sin cargo</em>}</span>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const cur = u.cargo || '';
                                      setEditingCargoId(u.id);
                                      setEditingCargoVal(cur);
                                      setEditingCargoCustom(Boolean(cur && !CARGOS_SALUD_OFICIALES.includes(cur)));
                                    }}
                                    className="p-1 rounded hover:bg-blue-50 text-[#016098] cursor-pointer"
                                    title="Actualizar Cargo"
                                  >
                                    <Edit3 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 font-semibold text-slate-700">{u.licencias}</td>
                            <td className="py-2.5 px-3 text-center">
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                                  u.cuenta_bloqueada
                                    ? 'bg-red-100 text-red-800'
                                    : u.estado_cuenta === 'ACTIVO'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : 'bg-rose-100 text-rose-800'
                                }`}
                              >
                                {u.cuenta_bloqueada ? 'BLOQUEADA' : u.estado_cuenta}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  <datalist id="cargos-salud-oficiales">
                    {[
                      'Administrativo',
                      'Asistente Social',
                      'Auxiliar de Servicio',
                      'Cirujano Dentista',
                      'Conductor',
                      'Director',
                      'Educadora de Párvulos',
                      'Enfermera',
                      'Enfermero',
                      'Fonoaudióloga',
                      'Fonoaudiólogo',
                      'Informático',
                      'Kinesióloga',
                      'Kinesiólogo',
                      'Matrona',
                      'Matrón',
                      'Médico',
                      'Nutricionista',
                      'Odontóloga',
                      'Odontólogo',
                      'Podólogo',
                      'Psicóloga',
                      'Psicólogo',
                      'Químico Farmacéutico',
                      'Radiooperador',
                      'Secretaria',
                      'TENS',
                      'TONS',
                      'Tecnólogo Médico',
                      'Terapeuta Ocupacional',
                      'Trabajadora Social'
                    ].map((c) => (
                      <option key={c} value={c} />
                    ))}
                  </datalist>
                </div>
              </div>
            </div>
          );
        })()}

      {/* =====================================================================
          MODAL CONFIGURACIÓN DE NOTIFICACIONES AUTOMÁTICAS POR CORREO
      ===================================================================== */}
      {showNotifModal && (
        <div className="fixed inset-0 bg-slate-950/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-lg w-full overflow-hidden border border-slate-200">
            <div className="px-6 py-4 bg-[#016098] text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Bell className="w-4 h-4 text-[#39BABD]" />
                <h3 className="font-bold text-sm">Configurar Notificaciones por Correo (Salud)</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowNotifModal(false)}
                className="text-blue-100 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleGuardarNotifConfig} className="p-6 space-y-4 text-xs">
              <p className="text-slate-600">
                Los avisos se envían automáticamente desde <strong>informatica@cmds.cl</strong> vía Microsoft Graph. Puedes ingresar uno o varios correos separados por coma.
              </p>

              <div className="space-y-1.5">
                <label className="flex items-center gap-2 font-bold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={notifConfig.notificar_nueva_solicitud}
                    onChange={(e) =>
                      setNotifConfig({ ...notifConfig, notificar_nueva_solicitud: e.target.checked })
                    }
                    className="rounded border-slate-300"
                  />
                  <span>Notificar al crearse una nueva solicitud de un Director (Dirección de Salud)</span>
                </label>
                <textarea
                  rows={2}
                  value={notifConfig.correos_aprobadores_salud}
                  onChange={(e) =>
                    setNotifConfig({ ...notifConfig, correos_aprobadores_salud: e.target.value })
                  }
                  placeholder="Ej: aprobador1@cmds-salud.cl, aprobador2@cmds-salud.cl"
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-mono"
                />
              </div>

              <div className="space-y-1.5">
                <label className="flex items-center gap-2 font-bold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={notifConfig.notificar_resolucion_salud}
                    onChange={(e) =>
                      setNotifConfig({ ...notifConfig, notificar_resolucion_salud: e.target.checked })
                    }
                    className="rounded border-slate-300"
                  />
                  <span>Notificar al Director solicitante y a TI cuando Dirección de Salud apruebe o rechace</span>
                </label>
                <label className="block text-[11px] font-bold text-slate-600">
                  Correos del Departamento de TI a notificar:
                </label>
                <textarea
                  rows={2}
                  value={notifConfig.correos_ti}
                  onChange={(e) => setNotifConfig({ ...notifConfig, correos_ti: e.target.value })}
                  placeholder="Ej: rhormazabal@cmds.cl, informatica@cmds.cl"
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-mono"
                />
                <p className="text-[11px] text-slate-500">
                  El Director solicitante recibe el aviso automáticamente en su correo registrado en la solicitud.
                </p>
              </div>

              <div className="space-y-1.5 pt-2 border-t border-slate-100">
                <label className="block font-bold text-slate-800">
                  Copia (CC) fija al enviar credenciales de cuentas creadas al Director:
                </label>
                <textarea
                  rows={2}
                  value={notifConfig.correos_cc_credenciales}
                  onChange={(e) =>
                    setNotifConfig({ ...notifConfig, correos_cc_credenciales: e.target.value })
                  }
                  placeholder="Ej: direccion.salud@cmds-salud.cl, rhormazabal@cmds.cl"
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-mono"
                />
                <p className="text-[11px] text-slate-500">
                  Se precargará automáticamente en el campo Copia CC del Panel TI cada vez que se envíe el Excel con credenciales al Director.
                </p>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowNotifModal(false)}
                  className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingNotif}
                  className="px-4 py-2 rounded-xl bg-[#016098] hover:bg-[#024a8d] text-white font-extrabold cursor-pointer disabled:opacity-60"
                >
                  {savingNotif ? 'Guardando...' : 'Guardar Configuración'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
