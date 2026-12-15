const fs = require('fs');
const path = require('path');
const { Pool, Client, types } = require('pg');
const bcrypt = require('bcryptjs');
require('dotenv').config({ path: path.join(__dirname, '.env'), override: true });

// Convertir BIGINT (20) y NUMERIC (1700) a Number en JS
types.setTypeParser(20, val => (val === null ? null : parseInt(val, 10)));
types.setTypeParser(1700, val => (val === null ? null : Number(val)));

const DATA_DIR = path.join(__dirname, 'data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

// ============================================================================
// CATÁLOGO OFICIAL DE DOMINIOS DEL TENANT MICROSOFT 365 CMDS
// ============================================================================
const INITIAL_DOMINIOS = [
  {
    id: 1,
    dominio: 'cmds.cl',
    nombre: 'Casa Central y Administración Corporativa',
    sector: 'ADMINISTRACION',
    descripcion: 'Direcciones corporativas, DAF, RRHH, Jurídica, Informática, Control Interno y Administración Central.',
    activo: true
  },
  {
    id: 2,
    dominio: 'cmds-salud.cl',
    nombre: 'Dirección de Salud y Atención Primaria (APS)',
    sector: 'SALUD',
    descripcion: 'Dirección de Salud, 8 CESFAM comunales, Farmacia Comunal, Droguería y Central de Servicios.',
    activo: true
  },
  {
    id: 3,
    dominio: 'cmds-educacion.cl',
    nombre: 'Dirección de Educación, Establecimientos y Estudiantes',
    sector: 'EDUCACION',
    descripcion: 'Liceos, Escuelas, Jardines Infantiles VTF, PIE, Docentes, Asistentes de la Educación y Alumnado.',
    activo: true
  }
];

// ============================================================================
// CATÁLOGO DE TIPOS DE LICENCIA MICROSOFT 365
// ============================================================================
const INITIAL_TIPOS_LICENCIA = [
  {
    id: 1,
    codigo_sku: 'O365_E3',
    sku_microsoft: 'ENTERPRISEPACK',
    nombre: 'Office 365 E3',
    categoria: 'FUNCIONARIO',
    incluye_apps: 'Word, Excel, PowerPoint, Outlook (Desktop + Web), Microsoft Teams, OneDrive (1 TB), SharePoint, Exchange Plan 2 (100 GB)',
    incluye_teams: true,
    color_hex: '#016098'
  },
  {
    id: 2,
    codigo_sku: 'O365_E1',
    sku_microsoft: 'STANDARDPACK',
    nombre: 'Office 365 E1',
    categoria: 'FUNCIONARIO',
    incluye_apps: 'Word, Excel, PowerPoint, Outlook (Solo Web/Móvil), Microsoft Teams, OneDrive (1 TB), SharePoint, Exchange Plan 1 (50 GB)',
    incluye_teams: true,
    color_hex: '#39BABD'
  },
  {
    id: 3,
    codigo_sku: 'M365_BUS_BASIC',
    sku_microsoft: 'O365_BUSINESS_ESSENTIALS_NOTEAMS',
    nombre: 'Microsoft 365 Business Basic (no Teams)',
    categoria: 'FUNCIONARIO',
    incluye_apps: 'Word, Excel, PowerPoint, Outlook (Web y Móvil), Exchange (50 GB), OneDrive (1 TB), SharePoint — SIN MICROSOFT TEAMS',
    incluye_teams: false,
    color_hex: '#f59e0b'
  },
  {
    id: 4,
    codigo_sku: 'O365_A3_FACULTY',
    sku_microsoft: 'M365EDU_A3_FACULTY',
    nombre: 'Office 365 A3 (Education Faculty Pricing)',
    categoria: 'FUNCIONARIO',
    incluye_apps: 'Office Desktop Completo, Microsoft Teams Educación, OneDrive (1 TB), Exchange Plan 2, SharePoint, Forms, Bookings',
    incluye_teams: true,
    color_hex: '#6366f1'
  },
  {
    id: 5,
    codigo_sku: 'O365_A3_STUDENT',
    sku_microsoft: 'M365EDU_A3_STUUSEBNFT',
    nombre: 'Office 365 A3 Student use benefit (Education Student Pricing)',
    categoria: 'ESTUDIANTE',
    incluye_apps: 'Office Desktop y Web para Estudiantes, Microsoft Teams Educación, OneDrive Estudiantil, Correo Institucional Alumno',
    incluye_teams: true,
    color_hex: '#10b981'
  }
];

// ============================================================================
// DISTRIBUCIÓN INICIAL DE CUPOS DE LICENCIAS POR DOMINIO (207.500 TOTAL)
// ============================================================================
const INITIAL_CUPOS_LICENCIA = [
  {
    id: 1,
    dominio_id: 1, // cmds.cl
    tipo_licencia_id: 1, // Office 365 E3
    total_licencias: 200,
    licencias_asignadas: 0,
    umbral_alerta_pct: 85,
    observacion: 'Dotación Casa Central y Direcciones Administrativas (cmds.cl)'
  },
  {
    id: 2,
    dominio_id: 2, // cmds-salud.cl
    tipo_licencia_id: 1, // Office 365 E3
    total_licencias: 1600,
    licencias_asignadas: 0,
    umbral_alerta_pct: 85,
    observacion: 'Dotación Profesional y Clínica Salud APS (cmds-salud.cl)'
  },
  {
    id: 3,
    dominio_id: 2, // cmds-salud.cl
    tipo_licencia_id: 2, // Office 365 E1
    total_licencias: 400,
    licencias_asignadas: 0,
    umbral_alerta_pct: 85,
    observacion: 'Dotación Operativa Web + Teams Salud APS (cmds-salud.cl)'
  },
  {
    id: 4,
    dominio_id: 2, // cmds-salud.cl
    tipo_licencia_id: 3, // Microsoft 365 Business Basic (no Teams)
    total_licencias: 300,
    licencias_asignadas: 0,
    umbral_alerta_pct: 85,
    observacion: 'Cuentas Correo y Web sin Teams Salud APS (cmds-salud.cl)'
  },
  {
    id: 5,
    dominio_id: 3, // cmds-educacion.cl
    tipo_licencia_id: 4, // Office 365 A3 (Education Faculty Pricing)
    total_licencias: 5000,
    licencias_asignadas: 0,
    umbral_alerta_pct: 90,
    observacion: 'Docentes, Directivos y Funcionarios de Educación (cmds-educacion.cl)'
  },
  {
    id: 6,
    dominio_id: 3, // cmds-educacion.cl
    tipo_licencia_id: 5, // Office 365 A3 Student use benefit
    total_licencias: 200000,
    licencias_asignadas: 0,
    umbral_alerta_pct: 90,
    observacion: 'Beneficio Estudiantil para Alumnos de la Red Educativa CMDS (cmds-educacion.cl)'
  }
];

// ============================================================================
// LOS 89 ESTABLECIMIENTOS / UNIDADES OFICIALES DE CMDS
// ============================================================================
const RAW_UNIDADES_CMDS = [
  // CASA CENTRAL / ADMINISTRACIÓN (cmds.cl)
  { codigo_unidad: 301, cenco: 501131, nombre: 'SECRETARIA GENERAL EJECUTIVA', sector: 'ADMINISTRACION', dominio_sugerido: 'cmds.cl' },
  { codigo_unidad: 350, cenco: 501137, nombre: 'DIRECCION DE ADMINISTRACION Y FINANZAS (DAF)', sector: 'ADMINISTRACION', dominio_sugerido: 'cmds.cl' },
  { codigo_unidad: 355, cenco: 501144, nombre: 'DIRECCION DE RECURSOS HUMANOS', sector: 'ADMINISTRACION', dominio_sugerido: 'cmds.cl' },
  { codigo_unidad: 373, cenco: 501133, nombre: 'COMUNICACION Y ASUNTOS PUBLICOS', sector: 'ADMINISTRACION', dominio_sugerido: 'cmds.cl' },
  { codigo_unidad: 374, cenco: 501155, nombre: 'CONTROL INTERNO', sector: 'ADMINISTRACION', dominio_sugerido: 'cmds.cl' },
  { codigo_unidad: 375, cenco: 501132, nombre: 'DEPARTAMENTO JURIDICO', sector: 'ADMINISTRACION', dominio_sugerido: 'cmds.cl' },
  { codigo_unidad: 376, cenco: null, nombre: 'CALIDAD VIDA SANA', sector: 'ADMINISTRACION', dominio_sugerido: 'cmds.cl' },
  { codigo_unidad: 377, cenco: 501141, nombre: 'DEPARTAMENTO DE INFORMATICA (TI)', sector: 'ADMINISTRACION', dominio_sugerido: 'cmds.cl' },
  { codigo_unidad: 378, cenco: 501135, nombre: 'DEPARTAMENTO EXTRAESCOLAR', sector: 'ADMINISTRACION', dominio_sugerido: 'cmds.cl' },
  { codigo_unidad: 381, cenco: 501147, nombre: 'DEPARTAMENTO DE OBRAS', sector: 'ADMINISTRACION', dominio_sugerido: 'cmds.cl' },
  { codigo_unidad: 384, cenco: 503136, nombre: 'SUBVENCION ESCOLAR PREFERENCIAL (S.E.P.)', sector: 'ADMINISTRACION', dominio_sugerido: 'cmds.cl' },
  { codigo_unidad: 386, cenco: 501148, nombre: 'DEPARTAMENTO DE PLANIFICACION', sector: 'ADMINISTRACION', dominio_sugerido: 'cmds.cl' },
  { codigo_unidad: 400, cenco: 501134, nombre: 'DIRECCION DE EDUCACION (CASA CENTRAL)', sector: 'ADMINISTRACION', dominio_sugerido: 'cmds.cl' },

  // EDUCACIÓN: LICEOS, ESCUELAS, JARDINES VTF Y PIE (cmds-educacion.cl)
  { codigo_unidad: 12, cenco: 501001, nombre: 'LICEO A-12 COMERCIAL JERARDO MUÑOZ CAMPOS', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 13, cenco: 501009, nombre: 'LICEO B-13 JOSE SANTOS OSSA', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 14, cenco: 501002, nombre: 'LICEO A-14 TECNICO', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 15, cenco: 501003, nombre: 'LICEO A-15 MARIO BAHAMONDES SILVA', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 16, cenco: 501004, nombre: 'LICEO A-16 INDUSTRIAL EULOGIO GORDO MONEO', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 17, cenco: 501005, nombre: 'LICEO A-17 MARTA NAREA DIAZ', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 22, cenco: 501006, nombre: 'LICEO A-22 LA PORTADA', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 26, cenco: 501007, nombre: 'LICEO A-26 OSCAR BONILLA BRADANOVIC', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 29, cenco: 501010, nombre: 'LICEO B-29 ANDRES SABELLA', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 32, cenco: 501011, nombre: 'LICEO B-32 DOMINGO HERRERA RIVERA', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 33, cenco: 501008, nombre: 'LICEO POLITECNICO A-33 LOS ARENALES', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 35, cenco: 501012, nombre: 'COLEGIO B-35 ANTONIO RENDIC', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 36, cenco: 501013, nombre: 'LICEO B-36 EXPERIMENTAL ARTISTICO', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 56, cenco: 501031, nombre: 'ESCUELA E-56 SANTIAGO AMENGUAL', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 57, cenco: 501032, nombre: 'ESCUELA E-57 JUAN PABLO II', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 58, cenco: 501014, nombre: 'ESCUELA D-58 JAPON', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 59, cenco: 501015, nombre: 'ESCUELA D-59 ESPAÑA', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 60, cenco: 501042, nombre: 'ESCUELA F-60 ARMANDO CARRERA GONZALEZ', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 65, cenco: 501016, nombre: 'ESCUELA D-65 PADRE GUSTAVO LE PAIGE', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 66, cenco: 501017, nombre: 'ESCUELA D-66 REPUBLICA DE ITALIA', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 67, cenco: 501033, nombre: 'ESCUELA E-67 CLAUDIO MATTE PEREZ', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 68, cenco: 501018, nombre: 'ESCUELA D-68 JOSE PAPIC RADNIC', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 72, cenco: 501019, nombre: 'ESCUELA D-72 LJUBICA DOMIC W.', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 73, cenco: 501020, nombre: 'ESCUELA D-73 REPUBLICA DE LOS EE.UU.', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 74, cenco: 501021, nombre: 'ESCUELA D-74 ALCALDE MAXIMILIANO POBLETE', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 75, cenco: 501022, nombre: 'ESCUELA D-75 DARIO SALAS DIAZ', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 77, cenco: 501034, nombre: 'ESCUELA E-77 JUAN SANDOVAL CARRASCO', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 78, cenco: 501043, nombre: 'ESCUELA F-78 GENERAL MANUEL BAQUEDANO', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 79, cenco: 501035, nombre: 'ESCUELA E-79 REPUBLICA DEL ECUADOR', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 80, cenco: 501036, nombre: 'ESCUELA E-80 ARTURO PRAT CHACON', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 81, cenco: 501037, nombre: 'ESCUELA E-81 HEROES DE LA CONCEPCION', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 84, cenco: 501038, nombre: 'ESCUELA E-84 LAS AMERICAS', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 85, cenco: 501023, nombre: 'ESCUELA D-85 ROMULO PEÑA MATURANA', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 86, cenco: 501024, nombre: 'ESCUELA D-86 JUAN LOPEZ', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 87, cenco: 501039, nombre: 'ESCUELA E-87 LAS ROCAS', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 88, cenco: 501040, nombre: 'ESCUELA E-88', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 89, cenco: 501044, nombre: 'ESCUELA F-89 FUNDACION MINERA ESCONDIDA', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 90, cenco: 501025, nombre: 'ESCUELA D-90 REPUBLICA DE ARGENTINA', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 94, cenco: 501045, nombre: 'ESCUELA F-94 SANTIAGO RIFO', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 96, cenco: 501046, nombre: 'LICEO F-96', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 97, cenco: 501041, nombre: 'ESCUELA E-97 LA BANDERA', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 111, cenco: 501049, nombre: 'ESCUELA G-111 GABRIELA MISTRAL', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 112, cenco: 501047, nombre: 'ESCUELA F-112', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 113, cenco: 501050, nombre: 'ESCUELA G-113', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 121, cenco: 501026, nombre: 'ESCUELA D-121 HUMBERTO GONZALEZ ECHEGOYEN', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 128, cenco: 501048, nombre: 'ESCUELA F-128', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 129, cenco: 501027, nombre: 'ESCUELA D-129 JUAN PABLO II', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 135, cenco: 501051, nombre: 'ESCUELA D-135', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 136, cenco: 501028, nombre: 'ESCUELA D-136 REVERENDO PADRE PATRICIO CARIOLA', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 138, cenco: 501029, nombre: 'ESCUELA D-138 PADRE ALBERTO HURTADO', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 139, cenco: 501030, nombre: 'ESCUELA D-139 "ELMO FUNES"', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 501, cenco: 505072, nombre: 'JARDIN INFANTIL "ESPERANZA"', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 502, cenco: 505071, nombre: 'JARDIN INFANTIL "RIQUEZA ESCONDIDA"', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 503, cenco: 505074, nombre: 'JARDIN INFANTIL "RINCONCITO FELIZ"', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 504, cenco: 505073, nombre: 'SALA CUNA "PEDACITO DE SOL"', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 505, cenco: 505076, nombre: 'JARDIN INFANTIL ARBOLIA', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 506, cenco: 505077, nombre: 'JARDIN INFANTIL CABALLITO DE MAR', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 507, cenco: 505078, nombre: 'JARDIN INFANTIL PORTAL DE BELEN', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 508, cenco: 505075, nombre: 'JARDIN INFANTIL PANKARITA', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 509, cenco: 505079, nombre: 'JARDIN INFANTIL SUEÑO DE COLORES', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 510, cenco: 505080, nombre: 'JARDIN INFANTIL PERLITAS DEL DESIERTO', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 511, cenco: 501053, nombre: 'GUARDIAS VTF', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 512, cenco: 505081, nombre: 'JARDIN INFANTIL SEMILLITA', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },
  { codigo_unidad: 530, cenco: 504153, nombre: 'PROYECTO DE INTEGRACION ESCOLAR (PIE)', sector: 'EDUCACION', dominio_sugerido: 'cmds-educacion.cl' },

  // SALUD APS (cmds-salud.cl)
  { codigo_unidad: 600, cenco: 801014, nombre: 'DIRECCION DE SALUD ATENCION PRIMARIA', sector: 'SALUD', dominio_sugerido: 'cmds-salud.cl' },
  { codigo_unidad: 601, cenco: 801004, nombre: 'CESFAM DR. ANTONIO RENDIC', sector: 'SALUD', dominio_sugerido: 'cmds-salud.cl' },
  { codigo_unidad: 602, cenco: 801003, nombre: 'CESFAM CENTRO SUR', sector: 'SALUD', dominio_sugerido: 'cmds-salud.cl' },
  { codigo_unidad: 603, cenco: 801006, nombre: 'CESFAM CORVALLIS', sector: 'SALUD', dominio_sugerido: 'cmds-salud.cl' },
  { codigo_unidad: 604, cenco: 801002, nombre: 'CESFAM JUAN PABLO II', sector: 'SALUD', dominio_sugerido: 'cmds-salud.cl' },
  { codigo_unidad: 605, cenco: 801001, nombre: 'CESFAM NORTE', sector: 'SALUD', dominio_sugerido: 'cmds-salud.cl' },
  { codigo_unidad: 606, cenco: 801005, nombre: 'CESFAM ORIENTE', sector: 'SALUD', dominio_sugerido: 'cmds-salud.cl' },
  { codigo_unidad: 607, cenco: 801009, nombre: 'CENTRAL DE SERVICIOS SALUD', sector: 'SALUD', dominio_sugerido: 'cmds-salud.cl' },
  { codigo_unidad: 608, cenco: 801014, nombre: 'DIRECCION DE SALUD CODIGO DEL TRABAJO', sector: 'SALUD', dominio_sugerido: 'cmds-salud.cl' },
  { codigo_unidad: 610, cenco: 501087, nombre: 'UNIDAD SALUD 610', sector: 'SALUD', dominio_sugerido: 'cmds-salud.cl' },
  { codigo_unidad: 611, cenco: 801018, nombre: 'CESFAM DRA. MARIA CRISTINA ROJAS', sector: 'SALUD', dominio_sugerido: 'cmds-salud.cl' },
  { codigo_unidad: 612, cenco: 801012, nombre: 'DROGUERIA DE SALUD', sector: 'SALUD', dominio_sugerido: 'cmds-salud.cl' },
  { codigo_unidad: 613, cenco: 801021, nombre: 'FARMACIA COMUNAL', sector: 'SALUD', dominio_sugerido: 'cmds-salud.cl' },
  { codigo_unidad: 614, cenco: 801007, nombre: 'CESFAM VALDIVIESO', sector: 'SALUD', dominio_sugerido: 'cmds-salud.cl' },
  { codigo_unidad: 615, cenco: 801022, nombre: 'LABORATORIO CLINICO SARITA NUÑEZ', sector: 'SALUD', dominio_sugerido: 'cmds-salud.cl' },
  { codigo_unidad: 616, cenco: 801023, nombre: 'CECOSF COVIEFI', sector: 'SALUD', dominio_sugerido: 'cmds-salud.cl' },
  { codigo_unidad: 617, cenco: 801024, nombre: 'CECOSF LA CHIMBA', sector: 'SALUD', dominio_sugerido: 'cmds-salud.cl' },
  { codigo_unidad: 618, cenco: 801025, nombre: 'CPR SUR (CENTRO DE REHABILITACION)', sector: 'SALUD', dominio_sugerido: 'cmds-salud.cl' },
  { codigo_unidad: 619, cenco: 801026, nombre: 'SAR (SERVICIO DE ALTA RESOLUTIVIDAD)', sector: 'SALUD', dominio_sugerido: 'cmds-salud.cl' },
  { codigo_unidad: 620, cenco: 801027, nombre: 'CPR NORTE (CENTRO DE REHABILITACION)', sector: 'SALUD', dominio_sugerido: 'cmds-salud.cl' },
  { codigo_unidad: 621, cenco: 801028, nombre: 'BODEGA DE SALUD', sector: 'SALUD', dominio_sugerido: 'cmds-salud.cl' }
];

const INITIAL_ESTABLECIMIENTOS = RAW_UNIDADES_CMDS.map((u, idx) => ({
  id: idx + 1,
  ...u
}));

// ============================================================================
// SEMILLA DEMOSTRATIVA INICIAL DE USUARIOS M365 Y ASIGNACIONES
// ============================================================================
function buildInitialDemoData() {
  const defaultHash = bcrypt.hashSync('Cmds365#2026!', 12);

  const usuarios_sistema = [
    {
      id: 1,
      username: 'rhormazabal@cmds.cl',
      nombre_completo: 'Rodrigo Hormazábal Figueroa',
      email: 'rhormazabal@cmds.cl',
      cargo: 'Jefe Unidad de Tecnologías de la Información',
      password_hash: defaultHash,
      rol_acceso: 'ADMIN_SISTEMA',
      ambito: 'GLOBAL',
      debe_cambiar_clave: false,
      activo: true,
      intentos_fallidos: 0,
      bloqueado_hasta: null,
      ultimo_acceso: null,
      created_at: '2026-10-01T08:30:00.000Z'
    },
    {
      id: 2,
      username: 'admin',
      nombre_completo: 'Administrador General Licencias 365',
      email: 'ti@cmds.cl',
      cargo: 'Administrador Tenant Microsoft 365',
      password_hash: defaultHash,
      rol_acceso: 'ADMIN_SISTEMA',
      ambito: 'GLOBAL',
      debe_cambiar_clave: false,
      activo: true,
      intentos_fallidos: 0,
      bloqueado_hasta: null,
      ultimo_acceso: null,
      created_at: '2026-10-01T08:30:00.000Z'
    }
  ];

  // Sin cuentas demostrativas iniciales: la nómina se alimenta 100% desde Microsoft 365 (Graph API) o cargas reales CMDS
  const usuarios_m365 = [];
  const asignaciones_licencia = [];
  const movimientos_licencia = [];

  // Recalcular contadores asignados
  const cuposConConteo = INITIAL_CUPOS_LICENCIA.map(c => ({
    ...c,
    licencias_asignadas: 0
  }));

  return {
    dominios: INITIAL_DOMINIOS,
    tipos_licencia: INITIAL_TIPOS_LICENCIA,
    cupos_licencia: cuposConConteo,
    establecimientos: INITIAL_ESTABLECIMIENTOS,
    usuarios_m365,
    asignaciones_licencia,
    movimientos_licencia,
    usuarios_sistema,
    auditoria_accesos: [
      {
        id: 1,
        username: 'rhormazabal@cmds.cl',
        accion: 'INICIALIZACION_SISTEMA',
        ip: '127.0.0.1',
        exito: true,
        detalle: 'Aprovisionamiento inicial de Tenant Microsoft 365 CMDS (207.500 licencias en 3 dominios)',
        fecha: '2026-11-13T09:00:00.000Z'
      }
    ]
  };
}

// ============================================================================
// LECTURA / ESCRITURA STORE LOCAL DE RESPALDO (CON CACHÉ EN MEMORIA Y ESCRITURA ATÓMICA)
// ============================================================================
const REMOVED_DEMO_SYSTEM_USERS = new Set([
  'admin.central@cmds.cl',
  'educacion@cmds-educacion.cl',
  'salud@cmds-salud.cl',
  'auditor@cmds.cl',
  'consulta.salud@cmds-salud.cl',
  'consulta.educacion@cmds-educacion.cl'
]);

let memoryStoreCache = null;
let diskWritePending = false;
let pgStateCache = null;
let pgStateCacheTime = 0;
let pgSyncInFlightPromise = null;
let stateVersion = 1;

function invalidateStateCache() {
  pgStateCache = null;
  pgStateCacheTime = 0;
  stateVersion++;
}

function getStateVersion() {
  return stateVersion;
}

function readLocalStore() {
  if (memoryStoreCache) {
    return memoryStoreCache;
  }
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = fs.readFileSync(STORE_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.dominios) && Array.isArray(parsed.cupos_licencia)) {
        if (Array.isArray(parsed.usuarios_sistema)) {
          parsed.usuarios_sistema = parsed.usuarios_sistema.filter(
            u => !REMOVED_DEMO_SYSTEM_USERS.has(String(u.username || '').toLowerCase())
          );
        }
        memoryStoreCache = parsed;
        return memoryStoreCache;
      }
    }
  } catch (e) {
    console.warn('[DB] Advertencia leyendo store local, regenerando estructura base:', e.message);
  }
  const initial = buildInitialDemoData();
  memoryStoreCache = initial;
  writeLocalStore(initial);
  return memoryStoreCache;
}

function writeLocalStore(data) {
  memoryStoreCache = data;
  invalidateStateCache();
  if (diskWritePending) return;
  diskWritePending = true;
  setTimeout(async () => {
    diskWritePending = false;
    try {
      const tmpPath = `${STORE_PATH}.tmp`;
      await fs.promises.writeFile(tmpPath, JSON.stringify(memoryStoreCache), 'utf8');
      await fs.promises.rename(tmpPath, STORE_PATH);
    } catch (e) {
      console.warn('[DB] Advertencia escribiendo store local:', e.message);
    }
  }, 150).unref();
}

// ============================================================================
// CONEXIÓN Y AUTO-APROVISIONAMIENTO POSTGRESQL (192.168.30.47:5432)
// ============================================================================
let pgPool = null;
let pgAvailable = false;
const targetDbName = String(process.env.PG_DB || 'bd_licencias_365').trim();

async function ensureDatabaseExists() {
  const adminClient = new Client({
    host: String(process.env.PG_HOST || '192.168.30.47').trim(),
    port: Number(process.env.PG_PORT || 5432),
    user: String(process.env.PG_USER || 'cmds_admin').trim(),
    password: String(process.env.PG_PASS || '').replace(/\r/g, ''),
    database: 'postgres',
    connectionTimeoutMillis: 12000
  });

  await adminClient.connect();
  try {
    const check = await adminClient.query('SELECT 1 FROM pg_database WHERE datname = $1', [targetDbName]);
    if (check.rowCount === 0) {
      console.log(`[DB] Creando base de datos PostgreSQL '${targetDbName}' en ${process.env.PG_HOST || '192.168.30.47'}...`);
      await adminClient.query(`CREATE DATABASE "${targetDbName}" ENCODING 'UTF8'`);
      console.log(`[DB] Base de datos '${targetDbName}' creada exitosamente.`);
    }
  } finally {
    await adminClient.end();
  }
}

async function initDatabase() {
  const store = readLocalStore();
  try {
    await ensureDatabaseExists();

    pgPool = new Pool({
      host: String(process.env.PG_HOST || '192.168.30.47').trim(),
      port: Number(process.env.PG_PORT || 5432),
      user: String(process.env.PG_USER || 'cmds_admin').trim(),
      password: String(process.env.PG_PASS || '').replace(/\r/g, ''),
      database: targetDbName,
      max: 15,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 12000
    });
    pgPool.on('error', (poolErr) => {
      console.warn('[DB] Advertencia en pool PostgreSQL:', poolErr.message);
    });

    const client = await pgPool.connect();
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS dominios (
          id SERIAL PRIMARY KEY,
          dominio VARCHAR(120) UNIQUE NOT NULL,
          nombre VARCHAR(200) NOT NULL,
          sector VARCHAR(50) NOT NULL,
          descripcion TEXT,
          activo BOOLEAN DEFAULT TRUE
        );

        CREATE TABLE IF NOT EXISTS tipos_licencia (
          id SERIAL PRIMARY KEY,
          codigo_sku VARCHAR(80) UNIQUE NOT NULL,
          sku_microsoft VARCHAR(100),
          nombre VARCHAR(220) NOT NULL,
          categoria VARCHAR(50) NOT NULL DEFAULT 'FUNCIONARIO',
          incluye_apps TEXT,
          incluye_teams BOOLEAN DEFAULT TRUE,
          color_hex VARCHAR(20) DEFAULT '#016098'
        );

        CREATE TABLE IF NOT EXISTS cupos_licencia (
          id SERIAL PRIMARY KEY,
          dominio_id INTEGER NOT NULL REFERENCES dominios(id) ON DELETE CASCADE,
          tipo_licencia_id INTEGER NOT NULL REFERENCES tipos_licencia(id) ON DELETE CASCADE,
          total_licencias INTEGER NOT NULL DEFAULT 0,
          licencias_asignadas INTEGER NOT NULL DEFAULT 0,
          umbral_alerta_pct INTEGER NOT NULL DEFAULT 85,
          observacion TEXT,
          UNIQUE(dominio_id, tipo_licencia_id)
        );

        CREATE TABLE IF NOT EXISTS establecimientos (
          id SERIAL PRIMARY KEY,
          codigo_unidad INTEGER UNIQUE NOT NULL,
          cenco INTEGER,
          nombre VARCHAR(250) NOT NULL,
          sector VARCHAR(50) NOT NULL,
          dominio_sugerido VARCHAR(120) NOT NULL
        );

        CREATE TABLE IF NOT EXISTS usuarios_m365 (
          id SERIAL PRIMARY KEY,
          rut VARCHAR(30),
          nombres VARCHAR(150) NOT NULL,
          apellidos VARCHAR(150) NOT NULL,
          nombre_completo VARCHAR(300) NOT NULL,
          email VARCHAR(220) UNIQUE NOT NULL,
          email_alias VARCHAR(220) DEFAULT '',
          dominio_id INTEGER NOT NULL REFERENCES dominios(id),
          establecimiento_id INTEGER REFERENCES establecimientos(id),
          cargo VARCHAR(180),
          departamento VARCHAR(180),
          tipo_cuenta VARCHAR(30) DEFAULT 'PERSONA',
          tipo_usuario VARCHAR(40) DEFAULT 'FUNCIONARIO',
          estado_cuenta VARCHAR(40) DEFAULT 'ACTIVO',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
        ALTER TABLE usuarios_m365 ADD COLUMN IF NOT EXISTS email_alias VARCHAR(220) DEFAULT '';
        ALTER TABLE usuarios_m365 ADD COLUMN IF NOT EXISTS tipo_cuenta VARCHAR(30) DEFAULT 'PERSONA';
        ALTER TABLE usuarios_m365 ADD COLUMN IF NOT EXISTS m365_object_id VARCHAR(100) DEFAULT '';
        ALTER TABLE usuarios_m365 ADD COLUMN IF NOT EXISTS cuenta_bloqueada BOOLEAN DEFAULT FALSE;

        CREATE TABLE IF NOT EXISTS config_m365_sync (
          id INTEGER PRIMARY KEY DEFAULT 1,
          tenant_id VARCHAR(120) DEFAULT '',
          client_id VARCHAR(120) DEFAULT '',
          client_secret TEXT DEFAULT '',
          thumbprint_sha1 VARCHAR(120) DEFAULT '',
          x5t VARCHAR(120) DEFAULT '',
          cert_pem TEXT DEFAULT '',
          private_key_pem TEXT DEFAULT '',
          auto_sync_enabled BOOLEAN DEFAULT TRUE,
          interval_minutes INTEGER DEFAULT 15,
          last_sync_at TIMESTAMP,
          last_sync_status VARCHAR(40) DEFAULT 'PENDIENTE',
          last_sync_summary TEXT DEFAULT '',
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS historial_sync_m365 (
          id SERIAL PRIMARY KEY,
          fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          origen VARCHAR(50) DEFAULT 'MANUAL',
          estado VARCHAR(30) DEFAULT 'OK',
          duracion_ms INTEGER DEFAULT 0,
          total_usuarios_graph INTEGER DEFAULT 0,
          usuarios_nuevos INTEGER DEFAULT 0,
          usuarios_actualizados INTEGER DEFAULT 0,
          altas_licencia INTEGER DEFAULT 0,
          bajas_licencia INTEGER DEFAULT 0,
          alias_actualizados INTEGER DEFAULT 0,
          detalle TEXT DEFAULT '',
          ejecutado_por VARCHAR(150) DEFAULT 'SYSTEM'
        );

        CREATE TABLE IF NOT EXISTS asignaciones_licencia (
          id SERIAL PRIMARY KEY,
          usuario_id INTEGER NOT NULL REFERENCES usuarios_m365(id) ON DELETE CASCADE,
          cupo_licencia_id INTEGER NOT NULL REFERENCES cupos_licencia(id) ON DELETE CASCADE,
          estado VARCHAR(30) NOT NULL DEFAULT 'ACTIVA',
          numero_ticket VARCHAR(80),
          asignado_por VARCHAR(150),
          observaciones TEXT,
          fecha_alta TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          fecha_baja TIMESTAMP,
          motivo_baja TEXT
        );

        CREATE TABLE IF NOT EXISTS movimientos_licencia (
          id SERIAL PRIMARY KEY,
          tipo_movimiento VARCHAR(50) NOT NULL,
          usuario_id INTEGER,
          usuario_email VARCHAR(220),
          usuario_nombre VARCHAR(300),
          cupo_licencia_id INTEGER,
          dominio_nombre VARCHAR(120),
          licencia_nombre VARCHAR(220),
          establecimiento_nombre VARCHAR(250),
          motivo TEXT,
          ticket_referencia VARCHAR(100),
          ejecutado_por VARCHAR(150),
          fecha_movimiento TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS usuarios_sistema (
          id SERIAL PRIMARY KEY,
          username VARCHAR(150) UNIQUE NOT NULL,
          nombre_completo VARCHAR(250) NOT NULL,
          email VARCHAR(200) NOT NULL,
          cargo VARCHAR(180),
          password_hash TEXT NOT NULL,
          rol_acceso VARCHAR(40) NOT NULL DEFAULT 'VISUALIZADOR',
          ambito VARCHAR(40) NOT NULL DEFAULT 'GLOBAL',
          establecimiento_id INTEGER REFERENCES establecimientos(id),
          debe_cambiar_clave BOOLEAN DEFAULT FALSE,
          activo BOOLEAN DEFAULT TRUE,
          intentos_fallidos INTEGER DEFAULT 0,
          bloqueado_hasta TIMESTAMP,
          ultimo_acceso TIMESTAMP,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
        ALTER TABLE usuarios_sistema ADD COLUMN IF NOT EXISTS establecimiento_id INTEGER REFERENCES establecimientos(id);

        CREATE TABLE IF NOT EXISTS auditoria_accesos (
          id SERIAL PRIMARY KEY,
          username VARCHAR(150),
          accion VARCHAR(100) NOT NULL,
          ip VARCHAR(80),
          exito BOOLEAN DEFAULT TRUE,
          detalle TEXT,
          fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS solicitudes_cuentas_salud (
          id SERIAL PRIMARY KEY,
          codigo_solicitud VARCHAR(50) UNIQUE NOT NULL,
          tipo_solicitud VARCHAR(30) NOT NULL DEFAULT 'CREACION',
          establecimiento_id INTEGER REFERENCES establecimientos(id),
          establecimiento_nombre VARCHAR(250) NOT NULL DEFAULT '',
          solicitante_id INTEGER REFERENCES usuarios_sistema(id),
          solicitante_username VARCHAR(150) NOT NULL,
          solicitante_nombre VARCHAR(250) NOT NULL,
          solicitante_email VARCHAR(200) DEFAULT '',
          estado VARCHAR(40) NOT NULL DEFAULT 'PENDIENTE_APROBACION',
          observacion_solicitante TEXT DEFAULT '',
          aprobador_id INTEGER REFERENCES usuarios_sistema(id),
          aprobador_nombre VARCHAR(250) DEFAULT '',
          fecha_aprobacion TIMESTAMP,
          observacion_aprobacion TEXT DEFAULT '',
          ejecutor_ti_id INTEGER REFERENCES usuarios_sistema(id),
          ejecutor_ti_nombre VARCHAR(250) DEFAULT '',
          fecha_ejecucion_ti TIMESTAMP,
          observacion_ti TEXT DEFAULT '',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
        ALTER TABLE solicitudes_cuentas_salud ADD COLUMN IF NOT EXISTS tipo_solicitud VARCHAR(30) NOT NULL DEFAULT 'CREACION';

        CREATE TABLE IF NOT EXISTS solicitudes_cuentas_items (
          id SERIAL PRIMARY KEY,
          solicitud_id INTEGER NOT NULL REFERENCES solicitudes_cuentas_salud(id) ON DELETE CASCADE,
          rut VARCHAR(30) DEFAULT '',
          nombres VARCHAR(150) NOT NULL,
          apellidos VARCHAR(150) NOT NULL,
          nombre_completo VARCHAR(300) NOT NULL,
          cargo VARCHAR(180) DEFAULT '',
          departamento VARCHAR(180) DEFAULT '',
          telefono_oficina VARCHAR(60) DEFAULT '',
          telefono_movil VARCHAR(60) DEFAULT '',
          correo_alternativo VARCHAR(200) DEFAULT '',
          correo_sugerido VARCHAR(220) NOT NULL,
          licencia_solicitada VARCHAR(40) NOT NULL DEFAULT 'O365_E3',
          licencia_aprobada VARCHAR(40) DEFAULT '',
          estado_item VARCHAR(40) NOT NULL DEFAULT 'PENDIENTE',
          observacion TEXT DEFAULT '',
          usuario_m365_id INTEGER,
          m365_object_id VARCHAR(100) DEFAULT '',
          licencia_actual VARCHAR(150) DEFAULT '',
          establecimiento_origen_id INTEGER,
          establecimiento_origen_nombre VARCHAR(250) DEFAULT '',
          establecimiento_destino_id INTEGER,
          establecimiento_destino_nombre VARCHAR(250) DEFAULT '',
          motivo_solicitud TEXT DEFAULT '',
          convertir_buzon_compartido BOOLEAN DEFAULT TRUE,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
        ALTER TABLE solicitudes_cuentas_items ADD COLUMN IF NOT EXISTS usuario_m365_id INTEGER;
        ALTER TABLE solicitudes_cuentas_items ADD COLUMN IF NOT EXISTS m365_object_id VARCHAR(100) DEFAULT '';
        ALTER TABLE solicitudes_cuentas_items ADD COLUMN IF NOT EXISTS licencia_actual VARCHAR(150) DEFAULT '';
        ALTER TABLE solicitudes_cuentas_items ADD COLUMN IF NOT EXISTS establecimiento_origen_id INTEGER;
        ALTER TABLE solicitudes_cuentas_items ADD COLUMN IF NOT EXISTS establecimiento_origen_nombre VARCHAR(250) DEFAULT '';
        ALTER TABLE solicitudes_cuentas_items ADD COLUMN IF NOT EXISTS establecimiento_destino_id INTEGER;
        ALTER TABLE solicitudes_cuentas_items ADD COLUMN IF NOT EXISTS establecimiento_destino_nombre VARCHAR(250) DEFAULT '';
        ALTER TABLE solicitudes_cuentas_items ADD COLUMN IF NOT EXISTS motivo_solicitud TEXT DEFAULT '';
        ALTER TABLE solicitudes_cuentas_items ADD COLUMN IF NOT EXISTS convertir_buzon_compartido BOOLEAN DEFAULT TRUE;

        CREATE TABLE IF NOT EXISTS repositorio_cuentas_liberadas (
          id SERIAL PRIMARY KEY,
          solicitud_id INTEGER REFERENCES solicitudes_cuentas_salud(id) ON DELETE SET NULL,
          codigo_solicitud VARCHAR(50) DEFAULT '',
          usuario_m365_id INTEGER,
          m365_object_id VARCHAR(100) DEFAULT '',
          nombre_completo VARCHAR(300) NOT NULL,
          email VARCHAR(220) NOT NULL,
          cargo VARCHAR(180) DEFAULT '',
          establecimiento_id INTEGER REFERENCES establecimientos(id),
          establecimiento_nombre VARCHAR(250) DEFAULT '',
          licencia_liberada VARCHAR(200) DEFAULT '',
          motivo_liberacion TEXT DEFAULT '',
          convertido_buzon_compartido BOOLEAN DEFAULT TRUE,
          solicitante_nombre VARCHAR(250) DEFAULT '',
          aprobador_nombre VARCHAR(250) DEFAULT '',
          ejecutor_ti_nombre VARCHAR(250) DEFAULT '',
          fecha_liberacion TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          fecha_retencion_hasta TIMESTAMP,
          observacion_ti TEXT DEFAULT '',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS config_notificaciones_salud (
          id INTEGER PRIMARY KEY DEFAULT 1,
          correos_aprobadores_salud TEXT DEFAULT '',
          correos_ti TEXT DEFAULT '',
          correos_cc_credenciales TEXT DEFAULT '',
          notificar_nueva_solicitud BOOLEAN DEFAULT TRUE,
          notificar_resolucion_salud BOOLEAN DEFAULT TRUE,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
        ALTER TABLE config_notificaciones_salud ADD COLUMN IF NOT EXISTS correos_cc_credenciales TEXT DEFAULT '';
      `);

      // Poblar tablas si están vacías
      const domCount = await client.query('SELECT COUNT(*)::int AS cnt FROM dominios');
      if (domCount.rows[0].cnt === 0) {
        console.log('[DB] Sembrando datos iniciales de Microsoft 365 CMDS en PostgreSQL...');
        for (const d of store.dominios) {
          await client.query(
            `INSERT INTO dominios (id, dominio, nombre, sector, descripcion, activo)
             VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (dominio) DO NOTHING`,
            [d.id, d.dominio, d.nombre, d.sector, d.descripcion, d.activo]
          );
        }
        await client.query(`SELECT setval('dominios_id_seq', (SELECT COALESCE(MAX(id), 1) FROM dominios))`);

        for (const t of store.tipos_licencia) {
          await client.query(
            `INSERT INTO tipos_licencia (id, codigo_sku, sku_microsoft, nombre, categoria, incluye_apps, incluye_teams, color_hex)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (codigo_sku) DO NOTHING`,
            [t.id, t.codigo_sku, t.sku_microsoft, t.nombre, t.categoria, t.incluye_apps, t.incluye_teams, t.color_hex]
          );
        }
        await client.query(`SELECT setval('tipos_licencia_id_seq', (SELECT COALESCE(MAX(id), 1) FROM tipos_licencia))`);

        for (const c of store.cupos_licencia) {
          await client.query(
            `INSERT INTO cupos_licencia (id, dominio_id, tipo_licencia_id, total_licencias, licencias_asignadas, umbral_alerta_pct, observacion)
             VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (dominio_id, tipo_licencia_id) DO NOTHING`,
            [c.id, c.dominio_id, c.tipo_licencia_id, c.total_licencias, c.licencias_asignadas, c.umbral_alerta_pct, c.observacion]
          );
        }
        await client.query(`SELECT setval('cupos_licencia_id_seq', (SELECT COALESCE(MAX(id), 1) FROM cupos_licencia))`);

        for (const e of store.establecimientos) {
          await client.query(
            `INSERT INTO establecimientos (id, codigo_unidad, cenco, nombre, sector, dominio_sugerido)
             VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (codigo_unidad) DO NOTHING`,
            [e.id, e.codigo_unidad, e.cenco, e.nombre, e.sector, e.dominio_sugerido]
          );
        }
        await client.query(`SELECT setval('establecimientos_id_seq', (SELECT COALESCE(MAX(id), 1) FROM establecimientos))`);

        for (const u of store.usuarios_m365) {
          await client.query(
            `INSERT INTO usuarios_m365 (id, rut, nombres, apellidos, nombre_completo, email, dominio_id, establecimiento_id, cargo, departamento, tipo_usuario, estado_cuenta, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) ON CONFLICT (email) DO NOTHING`,
            [u.id, u.rut, u.nombres, u.apellidos, u.nombre_completo, u.email, u.dominio_id, u.establecimiento_id, u.cargo, u.departamento, u.tipo_usuario, u.estado_cuenta, u.created_at, u.updated_at]
          );
        }
        await client.query(`SELECT setval('usuarios_m365_id_seq', (SELECT COALESCE(MAX(id), 1) FROM usuarios_m365))`);

        for (const a of store.asignaciones_licencia) {
          await client.query(
            `INSERT INTO asignaciones_licencia (id, usuario_id, cupo_licencia_id, estado, numero_ticket, asignado_por, observaciones, fecha_alta, fecha_baja, motivo_baja)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (id) DO NOTHING`,
            [a.id, a.usuario_id, a.cupo_licencia_id, a.estado, a.numero_ticket, a.asignado_por, a.observaciones, a.fecha_alta, a.fecha_baja, a.motivo_baja]
          );
        }
        await client.query(`SELECT setval('asignaciones_licencia_id_seq', (SELECT COALESCE(MAX(id), 1) FROM asignaciones_licencia))`);

        for (const m of store.movimientos_licencia) {
          await client.query(
            `INSERT INTO movimientos_licencia (id, tipo_movimiento, usuario_id, usuario_email, usuario_nombre, cupo_licencia_id, dominio_nombre, licencia_nombre, establecimiento_nombre, motivo, ticket_referencia, ejecutado_por, fecha_movimiento)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) ON CONFLICT (id) DO NOTHING`,
            [m.id, m.tipo_movimiento, m.usuario_id, m.usuario_email, m.usuario_nombre, m.cupo_licencia_id, m.dominio_nombre, m.licencia_nombre, m.establecimiento_nombre, m.motivo, m.ticket_referencia, m.ejecutado_por, m.fecha_movimiento]
          );
        }
        await client.query(`SELECT setval('movimientos_licencia_id_seq', (SELECT COALESCE(MAX(id), 1) FROM movimientos_licencia))`);

        for (const s of store.usuarios_sistema) {
          await client.query(
            `INSERT INTO usuarios_sistema (id, username, nombre_completo, email, cargo, password_hash, rol_acceso, ambito, debe_cambiar_clave, activo, intentos_fallidos, bloqueado_hasta, ultimo_acceso, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) ON CONFLICT (username) DO NOTHING`,
            [s.id, s.username, s.nombre_completo, s.email, s.cargo, s.password_hash, s.rol_acceso, s.ambito, s.debe_cambiar_clave, s.activo, s.intentos_fallidos, s.bloqueado_hasta, s.ultimo_acceso, s.created_at]
          );
        }
        await client.query(`SELECT setval('usuarios_sistema_id_seq', (SELECT COALESCE(MAX(id), 1) FROM usuarios_sistema))`);

        for (const aud of store.auditoria_accesos) {
          await client.query(
            `INSERT INTO auditoria_accesos (id, username, accion, ip, exito, detalle, fecha)
             VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (id) DO NOTHING`,
            [aud.id, aud.username, aud.accion, aud.ip, aud.exito, aud.detalle, aud.fecha]
          );
        }
        await client.query(`SELECT setval('auditoria_accesos_id_seq', (SELECT COALESCE(MAX(id), 1) FROM auditoria_accesos))`);
      }

      // Resguardar usuarios del sistema creados en modo local (store.json) antes de sincronizar desde PG
      if (fs.existsSync(STORE_PATH)) {
        try {
          const localParsed = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));
          if (Array.isArray(localParsed.usuarios_sistema)) {
            for (const lu of localParsed.usuarios_sistema) {
              const uname = String(lu.username || '').trim().toLowerCase();
              if (!uname || REMOVED_DEMO_SYSTEM_USERS.has(uname) || !lu.password_hash) continue;
              await client.query(
                `INSERT INTO usuarios_sistema
                 (username, nombre_completo, email, cargo, password_hash, rol_acceso, ambito, debe_cambiar_clave, activo, created_at)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                 ON CONFLICT (username) DO NOTHING`,
                [
                  uname,
                  lu.nombre_completo || uname,
                  lu.email || uname,
                  lu.cargo || '',
                  lu.password_hash,
                  lu.rol_acceso || 'VISUALIZADOR',
                  lu.ambito || 'GLOBAL',
                  Boolean(lu.debe_cambiar_clave),
                  lu.activo !== false,
                  lu.created_at || new Date().toISOString()
                ]
              );
            }
          }
        } catch (mergeErr) {
          console.warn('[DB] Advertencia fusionando usuarios_sistema locales:', mergeErr.message);
        }
      }

      // Eliminar cuentas demostrativas iniciales solicitadas por el administrador
      await client.query(
        `DELETE FROM usuarios_sistema WHERE LOWER(username) = ANY($1)`,
        [Array.from(REMOVED_DEMO_SYSTEM_USERS)]
      );

      // Sembrar o actualizar configuración inicial de Microsoft Graph (Entra ID) si existe m365_cert.json
      const certFilePath = path.join(DATA_DIR, 'm365_cert.json');
      if (fs.existsSync(certFilePath)) {
        try {
          const certData = JSON.parse(fs.readFileSync(certFilePath, 'utf8'));
          await client.query(
            `INSERT INTO config_m365_sync
              (id, tenant_id, client_id, thumbprint_sha1, x5t, cert_pem, private_key_pem, auto_sync_enabled, interval_minutes)
             VALUES (1, $1, $2, $3, $4, $5, $6, TRUE, 15)
             ON CONFLICT (id) DO UPDATE SET
               tenant_id = COALESCE(NULLIF(config_m365_sync.tenant_id, ''), EXCLUDED.tenant_id),
               client_id = COALESCE(NULLIF(config_m365_sync.client_id, ''), EXCLUDED.client_id),
               thumbprint_sha1 = COALESCE(NULLIF(config_m365_sync.thumbprint_sha1, ''), EXCLUDED.thumbprint_sha1),
               x5t = COALESCE(NULLIF(config_m365_sync.x5t, ''), EXCLUDED.x5t),
               cert_pem = COALESCE(NULLIF(config_m365_sync.cert_pem, ''), EXCLUDED.cert_pem),
               private_key_pem = COALESCE(NULLIF(config_m365_sync.private_key_pem, ''), EXCLUDED.private_key_pem)`,
            [
              certData.tenant_id || '95f4d8b5-b14f-45b1-9463-f6dff68ff1c6',
              certData.client_id || '791d04cf-ce04-4eb7-b572-e6f6e55e6b94',
              certData.thumbprint_sha1 || '',
              certData.x5t || '',
              certData.cert_pem || '',
              certData.private_key_pem || ''
            ]
          );
        } catch (e) {
          console.warn('[DB] Advertencia cargando m365_cert.json:', e.message);
        }
      }

      // Sincronizar store local desde PostgreSQL para mantener espejo actualizado
      await syncPgToLocal(pgPool);
      pgAvailable = true;
      console.log(`[DB] Conectado a PostgreSQL (${process.env.PG_HOST || '192.168.30.47'}:${process.env.PG_PORT || 5432}/${targetDbName}) — Tablas listas.`);
    } finally {
      client.release();
    }
  } catch (err) {
    pgAvailable = false;
    console.warn(`[DB] PostgreSQL no disponible (${err.message}). Operando con motor local sincronizado (store.json). Reintentando reconexión cada 30s...`);
    schedulePgReconnect();
  }
}

let pgReconnectTimer = null;
function schedulePgReconnect() {
  if (pgReconnectTimer) return;
  pgReconnectTimer = setInterval(async () => {
    if (pgAvailable) {
      clearInterval(pgReconnectTimer);
      pgReconnectTimer = null;
      return;
    }
    try {
      await initDatabase();
      if (pgAvailable) {
        clearInterval(pgReconnectTimer);
        pgReconnectTimer = null;
        console.log('[DB] Reconexión automática a PostgreSQL exitosa.');
      }
    } catch {
      // se reintentará en 30s
    }
  }, 30000).unref();
}

let lastStoreWriteTime = 0;

async function syncPgToLocal(clientOrPool) {
  const runner = clientOrPool || pgPool;
  if (!runner) return readLocalStore();

  // Recalcular contadores de licencias_asignadas en PG antes de leer
  await runner.query(`
    UPDATE cupos_licencia c
    SET licencias_asignadas = COALESCE((
      SELECT COUNT(*)::int
      FROM asignaciones_licencia a
      WHERE a.cupo_licencia_id = c.id AND a.estado = 'ACTIVA'
    ), 0)
  `);

  const [
    domRes,
    tipRes,
    cupRes,
    estRes,
    usrRes,
    asgRes,
    movRes,
    sysRes,
    audRes,
    notifRes
  ] = await Promise.all([
    runner.query('SELECT * FROM dominios ORDER BY id ASC'),
    runner.query('SELECT * FROM tipos_licencia ORDER BY id ASC'),
    runner.query('SELECT * FROM cupos_licencia ORDER BY id ASC'),
    runner.query('SELECT * FROM establecimientos ORDER BY codigo_unidad ASC'),
    runner.query('SELECT * FROM usuarios_m365 ORDER BY id DESC'),
    runner.query('SELECT * FROM asignaciones_licencia ORDER BY id DESC'),
    runner.query('SELECT * FROM movimientos_licencia ORDER BY fecha_movimiento DESC, id DESC LIMIT 15000'),
    runner.query('SELECT * FROM usuarios_sistema ORDER BY id ASC'),
    runner.query('SELECT * FROM auditoria_accesos ORDER BY fecha DESC, id DESC LIMIT 500'),
    runner.query('SELECT * FROM config_notificaciones_salud WHERE id = 1').catch(() => ({ rows: [] }))
  ]);

  const synced = {
    dominios: domRes.rows,
    tipos_licencia: tipRes.rows,
    cupos_licencia: cupRes.rows,
    establecimientos: estRes.rows,
    usuarios_m365: usrRes.rows,
    asignaciones_licencia: asgRes.rows,
    movimientos_licencia: movRes.rows,
    usuarios_sistema: sysRes.rows,
    auditoria_accesos: audRes.rows,
    config_notificaciones_salud: notifRes.rows[0] || null
  };

  const now = Date.now();
  memoryStoreCache = synced;
  pgStateCache = synced;
  pgStateCacheTime = now;
  if (now - lastStoreWriteTime > 60000) {
    lastStoreWriteTime = now;
    const tmpPath = `${STORE_PATH}.tmp`;
    fs.promises
      .writeFile(tmpPath, JSON.stringify(synced), 'utf8')
      .then(() => fs.promises.rename(tmpPath, STORE_PATH))
      .catch(() => {});
  }
  return synced;
}

async function getFullState(forceRefresh = false) {
  if (pgAvailable && pgPool) {
    if (!forceRefresh && pgStateCache && Date.now() - pgStateCacheTime < 60000) {
      return pgStateCache;
    }
    if (pgSyncInFlightPromise) {
      return pgSyncInFlightPromise;
    }
    pgSyncInFlightPromise = syncPgToLocal(pgPool).finally(() => {
      pgSyncInFlightPromise = null;
    });
    try {
      return await pgSyncInFlightPromise;
    } catch (e) {
      console.warn('[DB] Fallo lectura PG, usando store local:', e.message);
    }
  }
  const store = readLocalStore();
  const activeCountByCupo = new Map();
  for (const a of store.asignaciones_licencia) {
    if (a.estado === 'ACTIVA') {
      activeCountByCupo.set(a.cupo_licencia_id, (activeCountByCupo.get(a.cupo_licencia_id) || 0) + 1);
    }
  }
  store.cupos_licencia = store.cupos_licencia.map(c => ({
    ...c,
    licencias_asignadas: activeCountByCupo.get(c.id) || 0
  }));
  return store;
}

function getDbStatus() {
  return {
    engine: pgAvailable ? 'POSTGRESQL' : 'LOCAL_SYNC',
    host: pgAvailable ? 'Servidor Central PostgreSQL CMDS' : 'Motor Local Sincronizado',
    database: targetDbName,
    connected: pgAvailable
  };
}

module.exports = {
  initDatabase,
  getFullState,
  invalidateStateCache,
  getStateVersion,
  readLocalStore,
  writeLocalStore,
  getDbStatus,
  INITIAL_ESTABLECIMIENTOS,
  getPool: () => (pgAvailable ? pgPool : null),
  isPgAvailable: () => pgAvailable
};
