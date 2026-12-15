import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { read, utils, writeFile } from 'xlsx';
import { 
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell, ReferenceLine, LabelList, Legend
} from 'recharts';
import {
  Upload, FileText, Database, Trash2, Save, Download,
  Activity, Users, TrendingUp, AlertTriangle, CheckCircle, Server,
  BarChart3, UserCheck, FileJson, Sun, Moon, ChevronLeft, ChevronRight, ChevronDown, Calendar, Stethoscope, FileSpreadsheet, FileWarning, X, Scissors, Search,
  Settings, Plus, Pencil, Check, Building2, ClipboardList, LogOut, ShieldCheck, User, Lock, Eye, EyeOff, HardDrive, Trophy, RefreshCw, CheckCircle2
} from 'lucide-react';
import {
  normalizeId, parseDateFromLine, TIPOS_SERVICIOS_DEFAULT, TIPOS_ASISTENCIAL, TIPOS_ESPECIALIDADES, TIPOS_CAPITA_AMPLIADA, TIPOS_PAI, CUPS_TIPO_MAP,
  edadDetallada, grupoEtarioDesdeFN, esActaHistorica,
  RAD_TRIMS, mesClave, mesesDePeriodo, normContrato, normNit, firmaContrato, pctCumplimientoActa
} from './utils/logic';
import {
  ServiceTypeMeta, RipsRecord, UserRecord, MaestroCupItem,
  ProcessingStats, ChartDataPoint, RankingCupsItem, RankingPatientItem, DuplicateItem,
  Prestador, CustomCupsEntry, Acta, ActaServicio, AppUser, Renuncia
} from './types';
import { StorageService } from './services/storageService';
import { CloudStorage } from './services/supabaseClient';
import ActaModal from './components/ActaModal';
import ReportesTab from './components/ReportesTab';
import ErrorBoundary from './components/ErrorBoundary';

const MESES_NOMBRES_ES = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];

// ── Períodos, contratos y actas históricas (compartido) ───────────────────
// Cuántos grupos de dígitos coinciden en la misma posición (ASB-20001-2026-04 vs ASB 20001-2026-4 → 3)
const simContrato = (x: string, y: string) => {
  const gx = normContrato(x).match(/\d+/g) || [], gy = normContrato(y).match(/\d+/g) || [];
  let n = 0;
  for (let i = 0; i < Math.min(gx.length, gy.length); i++) if (Number(gx[i]) === Number(gy[i])) n++;
  return n;
};
// Un registro de prestador = NIT + contrato + régimen. Sin el régimen, Subsidiado y Contributivo
// con el mismo número de contrato se fusionaban al cargar/sincronizar y uno de los dos se perdía.
// Se compara el texto tal cual (sin normalizar): los duplicados escritos distinto no se fusionan
// solos —pueden tener metas distintas—; "Validar prestadores" los señala para resolverlos a mano.
const clavePrestador = (p: any) =>
  `${String(p?.nit ?? '')}|${String(p?.contrato ?? '')}|${String(p?.regimen || 'SUBSIDIADO').toUpperCase()}`;


// Clave "mismo contrato + régimen + meses evaluados" (dedup y auditoría de limpieza)
const clavePeriodoActa = (a: any) =>
  `${normContrato(a?.contrato) || a?.prestadorId}||${(a?.regimen || 'SUBSIDIADO').toUpperCase()}||` +
  (mesesDePeriodo(a?.periodoEvaluado).join('|') || String(a?.periodoEvaluado || '').trim().toLowerCase());

// ── Deduplicación de actas ─────────────────────────────────────────────────
// No renumera: el número de acta usa un sufijo fijo por trimestre (-1 = 1T, -2 = 2T, …).
// Las actas recuperadas a mano desde "Ver limpieza" (_conservar) nunca se eliminan.
function deduplicarActas(raw: import('./types').Acta[]): import('./types').Acta[] {
  const pct = (a: import('./types').Acta) => {
    const prog = (a.servicios || []).reduce((s, sv) => s + sv.programado, 0);
    const ejec = (a.servicios || []).reduce((s, sv) => s + Math.min(sv.ejecutado, sv.programado), 0);
    return prog > 0 ? ejec / prog : 0;
  };
  // Entre dos actas del mismo período queda la real antes que la histórica; luego la de mayor %
  const mejor = (ex: import('./types').Acta, a: import('./types').Acta) => {
    if (esActaHistorica(ex) !== esActaHistorica(a)) return esActaHistorica(ex) ? a : ex;
    return pct(a) > pct(ex) ? a : ex;
  };
  const periodoKey = (a: import('./types').Acta) =>
    mesesDePeriodo(a.periodoEvaluado).join('|') || String(a.periodoEvaluado || '').trim().toLowerCase();
  const reg = (a: import('./types').Acta) => (a.regimen || 'SUBSIDIADO').toUpperCase();
  // Paso 1: mismo id → una
  const byId = new Map<string, import('./types').Acta>();
  (raw || []).forEach(a => byId.set(a.id, a));
  // Las recuperadas a mano (_conservar) no pasan por los pasos 2 y 3
  const conservadas = [...byId.values()].filter(a => (a as any)._conservar);
  // Paso 2: misma acta regenerada (mismo prestador + régimen + número + período).
  // El régimen es obligatorio: el número de acta es igual en Subsidiado y Contributivo
  // (contrato + sufijo del trimestre) y, mientras faltó el registro de un régimen, sus actas
  // quedaron ligadas al registro del otro; sin el régimen, una borraba a la otra.
  const byNumero = new Map<string, import('./types').Acta>();
  [...byId.values()].filter(a => !(a as any)._conservar).forEach(a => {
    const key = `${a.prestadorId}||${reg(a)}||${a.numero}||${periodoKey(a)}`;
    const ex = byNumero.get(key);
    byNumero.set(key, ex ? mejor(ex, a) : a);
  });
  // Paso 3: mismo contrato + régimen + meses evaluados (aunque el período esté escrito distinto)
  const byPeriodo = new Map<string, import('./types').Acta>();
  [...byNumero.values()].forEach(a => {
    const key = `${normContrato(a.contrato) || a.prestadorId}||${reg(a)}||${periodoKey(a)}`;
    const ex = byPeriodo.get(key);
    byPeriodo.set(key, ex ? mejor(ex, a) : a);
  });
  return [...byPeriodo.values(), ...conservadas];
}

// Actas ligadas al registro del otro régimen (creadas cuando ambos regímenes compartían registro):
// se pasan al registro con el mismo contrato y el régimen del acta. Guarda prestadorIdAnterior.
function reasignarActasPorRegimen(actas: Acta[], prestadores: Prestador[]): { actas: Acta[]; movidas: number } {
  const reg = (x: any) => String(x?.regimen || 'SUBSIDIADO').toUpperCase();
  const porId = new Map<string, Prestador>(prestadores.map(p => [p.id, p] as [string, Prestador]));
  let movidas = 0;
  const out = actas.map(a => {
    if (!a.regimen) return a;
    const ligado = porId.get(a.prestadorId);
    if (ligado && reg(ligado) === reg(a)) return a;
    const contrato = a.contrato || ligado?.contrato;
    const nit = a.nit || ligado?.nit;
    if (!normContrato(contrato)) return a;
    let cands = prestadores.filter(p => reg(p) === reg(a) && normContrato(p.contrato) === normContrato(contrato));
    if (cands.length > 1 && normNit(nit)) cands = cands.filter(p => normNit(p.nit) === normNit(nit));
    if (cands.length === 0 && normNit(nit)) {
      cands = prestadores.filter(p => reg(p) === reg(a) && normNit(p.nit) === normNit(nit) && simContrato(p.contrato, contrato) >= 3);
    }
    if (cands.length !== 1 || cands[0].id === a.prestadorId) return a;
    movidas++;
    return { ...a, prestadorId: cands[0].id, prestadorIdAnterior: a.prestadorId } as Acta;
  });
  return { actas: out, movidas };
}

// ── Cada contrato con sus dos regímenes (v2.33) ────────────────────────────
// Todo contrato debe tener un registro SUBSIDIADO y uno CONTRIBUTIVO, cada uno con sus propias metas.
type Regimen = 'SUBSIDIADO' | 'CONTRIBUTIVO';
const REGIMENES: Regimen[] = ['SUBSIDIADO', 'CONTRIBUTIVO'];
const regimenDe = (x: any): Regimen => /CONTRIB/i.test(String(x?.regimen || '')) ? 'CONTRIBUTIVO' : 'SUBSIDIADO';
// firmaContrato (letras + números del contrato) está en utils/logic.ts
const claveContratoRegimen = (nit: any, contrato: any, regimen: Regimen) => `${normNit(nit)}|${firmaContrato(contrato)}|${regimen}`;
const listaTiposDe = (tipo?: string) =>
  tipo === 'ESPECIALIDADES' ? TIPOS_ESPECIALIDADES : tipo === 'CAPITA AMPLIADA' ? TIPOS_CAPITA_AMPLIADA : tipo === 'PAI' ? TIPOS_PAI : TIPOS_ASISTENCIAL;
const metasEnCero = (p: { metas?: ServiceTypeMeta[] }) => !(p.metas || []).some(m => m.active && m.monthlyGoal > 0);

type PropuestaMetas = { metas: ServiceTypeMeta[]; tipoContrato: NonNullable<Prestador['tipoContrato']>; fuente: string | null; aviso: string | null };
// Metas mensuales de un régimen a partir de SUS actas: programado ÷ meses del período (acta más reciente).
// Nunca se copian del otro régimen: si no hay actas, quedan en 0 para digitarlas.
function metasDesdeActas(actasReg: Acta[], tipoBase?: string, metasOtro?: ServiceTypeMeta[]): PropuestaMetas {
  const reales = actasReg.filter(a => !esActaHistorica(a) && (a.servicios || []).some(s => s.programado > 0));
  const tiposActa = new Set(reales.flatMap(a => (a.servicios || []).map(s => s.tipo)));
  const contiene = (lista: string[]) => [...tiposActa].every(t => lista.includes(t));
  let tipo = (tipoBase || 'ASISTENCIAL') as PropuestaMetas['tipoContrato'];
  if (tiposActa.has('PAI') || (tiposActa.size > 0 && contiene(TIPOS_PAI))) tipo = 'PAI';
  else if (tiposActa.size > 0 && !contiene(listaTiposDe(tipo))) {
    tipo = contiene(TIPOS_ASISTENCIAL) ? 'ASISTENCIAL' : contiene(TIPOS_CAPITA_AMPLIADA) ? 'CAPITA AMPLIADA' : contiene(TIPOS_ESPECIALIDADES) ? 'ESPECIALIDADES' : tipo;
  }
  const lista = listaTiposDe(tipo);
  const cero: ServiceTypeMeta[] = lista.map(t => ({ type: t, monthlyGoal: 0, active: true }));
  if (tipo === 'PAI') {
    return { metas: cero, tipoContrato: tipo, fuente: null,
      aviso: reales.length ? 'Contrato PAI: el acta guarda el total de biológicos, no la meta de cada uno. Digite las metas.' : null };
  }
  const ultimoMes = (a: Acta) => [...mesesDePeriodo(a.periodoEvaluado)].sort().slice(-1)[0] || '';
  const cands = reales.filter(a => mesesDePeriodo(a.periodoEvaluado).length > 0)
    .sort((x, y) => ultimoMes(y).localeCompare(ultimoMes(x)) || String(y.createdAt || '').localeCompare(String(x.createdAt || '')));
  if (!cands.length) return { metas: cero, tipoContrato: tipo, fuente: null, aviso: null };
  const a = cands[0];
  const n = mesesDePeriodo(a.periodoEvaluado).length;
  const mapa: Record<string, number> = {};
  let inexactas = 0;
  (a.servicios || []).forEach(s => {
    if (!(s.programado > 0)) return;
    if (s.programado % n !== 0) inexactas++;
    mapa[s.tipo] = Math.round(s.programado / n);
  });
  const metas: ServiceTypeMeta[] = lista.map(t => ({ type: t, monthlyGoal: mapa[t] || 0, active: true }));
  Object.keys(mapa).filter(t => !lista.includes(t)).forEach(t => metas.push({ type: t, monthlyGoal: mapa[t], active: true }));
  const avisos: string[] = [];
  if (inexactas) avisos.push(`${inexactas} servicio(s) no dan exacto al dividir entre ${n} mes(es): revíselos.`);
  if (metasOtro) {
    const firma = (ms: ServiceTypeMeta[]) => ms.filter(m => m.active && m.monthlyGoal > 0).map(m => `${m.type}=${m.monthlyGoal}`).sort().join(';');
    if (firma(metas) && firma(metas) === firma(metasOtro)) avisos.push('Salen iguales a las del otro régimen: el acta pudo generarse con las metas equivocadas. Revíselas.');
  }
  return { metas, tipoContrato: tipo, fuente: `acta ${a.numero} (${a.periodoEvaluado}): programado ÷ ${n} mes${n === 1 ? '' : 'es'}`, aviso: avisos.join(' ') || null };
}

type FaltanteRegimen = {
  clave: string;
  nit: string; nombre: string;
  contrato: string;                // tal como está escrito en el registro existente (o en el acta)
  regimen: Regimen;                // régimen que falta
  base: Prestador | null;          // registro del otro régimen; null = el contrato solo existe en actas
  plantilla: Partial<Prestador>;   // datos para precargar el formulario
  actas: Acta[];                   // actas reales de este contrato y régimen
  propuesta: PropuestaMetas;
};
type RevisionRegimenes = {
  totalContratos: number; completos: number;
  faltantes: FaltanteRegimen[];    // contratos con un solo régimen registrado
  soloActas: FaltanteRegimen[];    // contratos con actas reales pero sin ningún registro
  escritosDistinto: { nit: string; nombre: string; registros: Prestador[] }[];
  duplicados: { nit: string; nombre: string; regimen: Regimen; registros: Prestador[] }[];
  sinContrato: Prestador[];        // registros sin número de contrato
  porClave: Record<string, FaltanteRegimen>;
  claveDe: (nit: any, contrato: any, regimen: Regimen) => string;
};
function revisarRegimenes(prestadores: Prestador[], actas: Acta[]): RevisionRegimenes {
  const porId = new Map<string, Prestador>(prestadores.map(p => [p.id, p] as [string, Prestador]));
  // Firmas de contrato registradas por NIT. Una variante con un número de más al final
  // ("ASB-44378-2026-29-2", "44090-086-AS_4": número de acta digitado como contrato) se toma
  // como el mismo contrato si el NIT tiene registrado el número sin ese sufijo.
  const firmasNit: Record<string, Set<string>> = {};
  prestadores.forEach(p => {
    const f = firmaContrato(p.contrato);
    if (f) (firmasNit[normNit(p.nit)] = firmasNit[normNit(p.nit)] || new Set()).add(f);
  });
  const canon = (nitK: string, f: string) => {
    if (!f) return f;
    const nums = f.split('|')[1].split('-').length;
    const base = [...(firmasNit[nitK] || [])].find(b => b !== f && f.startsWith(b + '-') && b.split('|')[1].split('-').length === nums - 1);
    return base || f;
  };
  const claveDe = (nit: any, contrato: any, regimen: Regimen) => {
    const nitK = normNit(nit);
    return `${nitK}|${canon(nitK, firmaContrato(contrato))}|${regimen}`;
  };
  const contratoDeActa = (a: Acta) => a.contrato || porId.get(a.prestadorId)?.contrato || '';
  const nitDeActa = (a: Acta) => a.nit || porId.get(a.prestadorId)?.nit || '';
  const actasReales: Record<string, Acta[]> = {};
  actas.forEach(a => {
    if (esActaHistorica(a) || !firmaContrato(contratoDeActa(a))) return;
    const k = claveDe(nitDeActa(a), contratoDeActa(a), regimenDe(a.regimen ? a : porId.get(a.prestadorId)));
    (actasReales[k] = actasReales[k] || []).push(a);
  });
  const out: RevisionRegimenes = { totalContratos: 0, completos: 0, faltantes: [], soloActas: [], escritosDistinto: [], duplicados: [], sinContrato: [], porClave: {}, claveDe };
  const grupos: Record<string, Prestador[]> = {};
  prestadores.forEach(p => {
    if (!firmaContrato(p.contrato)) { out.sinContrato.push(p); return; }
    const k = claveDe(p.nit, p.contrato, 'SUBSIDIADO').replace(/\|SUBSIDIADO$/, '');
    (grupos[k] = grupos[k] || []).push(p);
  });
  Object.values(grupos).forEach(regs => {
    out.totalContratos++;
    const rep = regs[0];
    REGIMENES.forEach(r => {
      const delReg = regs.filter(p => regimenDe(p) === r);
      if (delReg.length > 1) out.duplicados.push({ nit: rep.nit, nombre: rep.nombre, regimen: r, registros: delReg });
    });
    if (new Set(regs.map(p => normContrato(p.contrato))).size > 1) out.escritosDistinto.push({ nit: rep.nit, nombre: rep.nombre, registros: regs });
    const faltan = REGIMENES.filter(r => !regs.some(p => regimenDe(p) === r));
    if (faltan.length === 0) { out.completos++; return; }
    faltan.forEach(r => {
      // Base: el registro existente con más metas (si hay repetidos)
      const base = [...regs].sort((x, y) => (y.metas || []).filter(m => m.monthlyGoal > 0).length - (x.metas || []).filter(m => m.monthlyGoal > 0).length)[0];
      const clave = claveDe(base.nit, base.contrato, r);
      const actasR = actasReales[clave] || [];
      const f: FaltanteRegimen = {
        clave, nit: base.nit, nombre: base.nombre, contrato: base.contrato, regimen: r, base, actas: actasR,
        plantilla: { nombre: base.nombre, nit: base.nit, departamento: base.departamento, municipio: base.municipio, vigencia: base.vigencia || '', repLegalIPS: base.repLegalIPS || '' },
        propuesta: metasDesdeActas(actasR, base.tipoContrato, base.metas),
      };
      out.faltantes.push(f); out.porClave[clave] = f;
    });
  });
  // Contratos que solo existen en actas (su registro se borró o nunca se creó)
  Object.entries(actasReales).forEach(([clave, lista]) => {
    const grupoK = clave.replace(/\|(SUBSIDIADO|CONTRIBUTIVO)$/, '');
    if (grupos[grupoK]) return;
    const a0 = [...lista].sort((x, y) => String(y.createdAt || '').localeCompare(String(x.createdAt || '')))[0];
    const r = regimenDe(a0.regimen ? a0 : porId.get(a0.prestadorId));
    const nitK = normNit(nitDeActa(a0));
    const delNit = prestadores.find(p => normNit(p.nit) === nitK);
    const nombre = delNit?.nombre || a0.empresa || (a0 as any).prestadorNombre || '';
    const f: FaltanteRegimen = {
      clave, nit: delNit?.nit || nitDeActa(a0), nombre, contrato: limpiarContratoTexto(contratoDeActa(a0)), regimen: r, base: null, actas: lista,
      plantilla: {
        nombre, nit: delNit?.nit || nitDeActa(a0),
        departamento: delNit?.departamento || a0.departamento || '', municipio: delNit?.municipio || a0.municipio || '',
        vigencia: a0.vigencia || '', repLegalIPS: a0.repLegalIPS || delNit?.repLegalIPS || '',
      },
      propuesta: metasDesdeActas(lista, undefined, undefined),
    };
    out.soloActas.push(f); out.porClave[clave] = f;
  });
  const orden = (x: FaltanteRegimen, y: FaltanteRegimen) => String(x.nombre).localeCompare(String(y.nombre)) || x.contrato.localeCompare(y.contrato);
  out.faltantes.sort(orden); out.soloActas.sort(orden);
  return out;
}
// Mismo criterio que limpiarContrato del formulario (mayúsculas, guiones normales, sin espacios)
const limpiarContratoTexto = (x: any) => String(x || '').toUpperCase().trim()
  .replace(/[‐-―−]/g, '-').replace(/\s*-\s*/g, '-').replace(/\s+/g, '-')
  .replace(/-+/g, '-').replace(/^-|-$/g, '');

// Reparte las actas de un grupo de registros (mismo NIT) en el registro de SU contrato y régimen.
// Las que no tienen registro de su régimen quedan en `huerfanas`.
function repartirActasGrupo(grupo: Prestador[], actas: Acta[]) {
  const ids = new Set(grupo.map(p => p.id));
  const delGrupo = [...new Map<string, Acta>(actas
    .filter(a => ids.has(a.prestadorId) || grupo.some(p => a.nit && a.nit === p.nit && a.contrato === p.contrato))
    .map(a => [a.id, a] as [string, Acta])).values()];
  const porDestino: Record<string, Acta[]> = {};
  const huerfanasPorClave: Record<string, { contrato: string; regimen: Regimen; firma: string; actas: Acta[] }> = {};
  delGrupo.forEach(a => {
    const ligado = grupo.find(p => p.id === a.prestadorId) || grupo.find(p => a.nit === p.nit && a.contrato === p.contrato);
    const rA = regimenDe(a.regimen ? a : ligado);
    let destino = ligado && regimenDe(ligado) === rA ? ligado : undefined;
    const c = a.contrato || ligado?.contrato || '';
    if (!destino) {
      const m = grupo.filter(p => regimenDe(p) === rA && normContrato(p.contrato) === normContrato(c));
      const m2 = m.length ? m : grupo.filter(p => regimenDe(p) === rA && firmaContrato(p.contrato) === firmaContrato(c));
      destino = m2.length === 1 ? m2[0] : undefined;
    }
    if (destino) { (porDestino[destino.id] = porDestino[destino.id] || []).push(a); return; }
    const k = `${firmaContrato(c) || normContrato(c)}||${rA}`;
    (huerfanasPorClave[k] = huerfanasPorClave[k] || { contrato: c, regimen: rA, firma: firmaContrato(c), actas: [] }).actas.push(a);
  });
  return { delGrupo, porDestino, huerfanas: Object.values(huerfanasPorClave) };
}

const DEFAULT_USERS: AppUser[] = [
  { id: '1', username: 'admin', password: 'admin123', nombre: 'Administrador', role: 'admin' },
  { id: '2', username: 'general', password: 'general123', nombre: 'Usuario General', role: 'general', permissions: ['dashboard','carga','prestadores','actas'] },
];

const ALL_PERMISSIONS = [
  { key: 'dashboard',     label: 'Dashboard',              desc: 'Ver estadísticas y gráficas generales',    icon: '📊' },
  { key: 'carga',         label: 'Carga de Datos',         desc: 'Subir y procesar archivos RIPS',           icon: '📂' },
  { key: 'prestadores',   label: 'Gestión de Prestadores', desc: 'Crear, editar y consultar prestadores',    icon: '🏥' },
  { key: 'actas',         label: 'Actas de Evaluación',    desc: 'Generar y gestionar actas',                icon: '📋' },
  { key: 'reportes',      label: 'Reportes',               desc: 'Ver y exportar reportes en Excel y PDF',   icon: '📈' },
  { key: 'renuncias',     label: 'Renuncias',               desc: 'Registrar y gestionar renuncias de afiliados', icon: '📝' },
  { key: 'mantenimiento', label: 'Mantenimiento',          desc: 'CUPS personalizados y tipos de servicio',  icon: '⚙️' },
  { key: 'usuarios',      label: 'Gestión de Usuarios',    desc: 'Crear y editar usuarios del sistema',      icon: '👥' },
];

function LoginScreen({ users, onLogin, theme }: { users: AppUser[]; onLogin: (u: AppUser) => void; theme: 'light'|'dark' }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const u = users.find(u => u.username === username.trim() && u.password === password);
    if (u) { onLogin(u); }
    else { setError('Usuario o contraseña incorrectos.'); }
  };

  return (
    <div className={`min-h-screen flex items-center justify-center p-4 ${theme === 'dark' ? 'bg-slate-950' : 'bg-slate-100'}`}>
      <div className={`w-full max-w-sm rounded-2xl shadow-2xl border p-8 ${theme === 'dark' ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'}`}>
        <div className="flex flex-col items-center mb-8">
          {/* Logo */}
          <div className="mb-5 relative">
            <div className="absolute inset-0 rounded-3xl blur-xl opacity-60" style={{ background: 'linear-gradient(135deg,#6366f1,#8b5cf6,#06b6d4)' }} />
            <div className="relative w-20 h-20 rounded-3xl flex items-center justify-center shadow-2xl" style={{ background: 'linear-gradient(135deg,#4f46e5,#7c3aed,#0891b2)' }}>
              <svg width="48" height="48" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg">
                {/* Bar chart bars */}
                <rect x="4"  y="30" width="7" height="14" rx="2.5" fill="white" fillOpacity="0.45"/>
                <rect x="14" y="22" width="7" height="22" rx="2.5" fill="white" fillOpacity="0.65"/>
                <rect x="24" y="14" width="7" height="30" rx="2.5" fill="white" fillOpacity="0.85"/>
                <rect x="34" y="6"  width="7" height="38" rx="2.5" fill="white"/>
                {/* Trend line */}
                <polyline points="7,28 17,20 27,12 37,4" stroke="white" strokeWidth="2" strokeOpacity="0.5" strokeLinecap="round" strokeLinejoin="round" fill="none"/>
                {/* Check badge */}
                <circle cx="38" cy="10" r="9" fill="#10b981"/>
                <polyline points="34,10 37,13 43,7" stroke="white" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" fill="none"/>
              </svg>
            </div>
          </div>
          <h1 className={`text-xl font-bold ${theme === 'dark' ? 'text-white' : 'text-slate-800'}`}>Evaluación Cápita</h1>
          <p className={`text-sm mt-1 ${theme === 'dark' ? 'text-slate-400' : 'text-slate-500'}`}>Inicia sesión para continuar</p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className={`text-xs font-semibold uppercase tracking-wide mb-1.5 block ${theme === 'dark' ? 'text-slate-400' : 'text-slate-500'}`}>Usuario</label>
            <div className="relative">
              <User className={`absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 ${theme === 'dark' ? 'text-slate-500' : 'text-slate-400'}`} />
              <input
                className={`w-full pl-9 pr-3 py-2.5 rounded-lg border text-sm outline-none focus:ring-2 focus:ring-indigo-500/30 ${theme === 'dark' ? 'bg-slate-800 border-slate-700 text-white' : 'bg-slate-50 border-slate-200 text-slate-900'}`}
                value={username} onChange={e => { setUsername(e.target.value); setError(''); }}
                placeholder="nombre de usuario" autoFocus autoComplete="username"
              />
            </div>
          </div>
          <div>
            <label className={`text-xs font-semibold uppercase tracking-wide mb-1.5 block ${theme === 'dark' ? 'text-slate-400' : 'text-slate-500'}`}>Contraseña</label>
            <div className="relative">
              <Lock className={`absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 ${theme === 'dark' ? 'text-slate-500' : 'text-slate-400'}`} />
              <input
                type={showPw ? 'text' : 'password'}
                className={`w-full pl-9 pr-10 py-2.5 rounded-lg border text-sm outline-none focus:ring-2 focus:ring-indigo-500/30 ${theme === 'dark' ? 'bg-slate-800 border-slate-700 text-white' : 'bg-slate-50 border-slate-200 text-slate-900'}`}
                value={password} onChange={e => { setPassword(e.target.value); setError(''); }}
                placeholder="contraseña" autoComplete="current-password"
              />
              <button type="button" onClick={() => setShowPw(v => !v)}
                className={`absolute right-3 top-1/2 -translate-y-1/2 ${theme === 'dark' ? 'text-slate-500 hover:text-slate-300' : 'text-slate-400 hover:text-slate-600'}`}>
                {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>
          {error && <p className="text-xs text-red-500 font-medium">{error}</p>}
          <button type="submit"
            className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold rounded-lg text-sm transition-all shadow-md shadow-indigo-500/20 active:scale-[0.98]">
            Ingresar
          </button>
        </form>
      </div>
    </div>
  );
}

function App() {
  // Evita guardar en Supabase durante la carga inicial
  const cloudInitialized = React.useRef(false);
  // Período pre-establecido desde el panel de radicación (override cuando periodoTexto está vacío)
  const radPeriodoOverride = React.useRef<string | null>(null);
  const radForcedPrestId = React.useRef<string | null>(null);
  const radForcedReg = React.useRef<string | null>(null); // 'SUBSIDIADO' | 'CONTRIBUTIVO' | null
  const radForcedScale = React.useRef<number | null>(null); // número de meses descargados
  // Prestador pendiente de generar acta después de procesar RIPS desde radicación
  const radPendingActa = React.useRef<any>(null);
  // Bandera para evitar loop infinito en dedup automático de actas
  const deduplicandoActas = React.useRef(false);

  // --- State ---
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof window !== 'undefined') {
      return (localStorage.getItem('theme') as 'light' | 'dark') || 'dark';
    }
    return 'dark';
  });

  const [scale, setScale] = useState<number>(1);
  const [metas, setMetas] = useState<ServiceTypeMeta[]>(() => {
    try {
      const saved = localStorage.getItem('rips_dashboard_metas');
      if (saved) {
        const parsed: ServiceTypeMeta[] = JSON.parse(saved);
        if (parsed.length > 0) {
          // Keep ALL saved types (including custom ones), add any missing defaults
          const savedMap = new Map(parsed.map(m => [m.type, m]));
          const defaultEntries = TIPOS_SERVICIOS_DEFAULT.map(t => savedMap.get(t) ?? { type: t, monthlyGoal: 0, active: true });
          const customEntries = parsed.filter(m => !TIPOS_SERVICIOS_DEFAULT.includes(m.type));
          return [...defaultEntries, ...customEntries];
        }
      }
    } catch { /* ignore */ }
    return TIPOS_SERVICIOS_DEFAULT.map(t => ({ type: t, monthlyGoal: 0, active: true }));
  });
  
  const [registros, setRegistros] = useState<RipsRecord[]>([]);
  // Líneas de Otros Servicios (insumos, observación…) — no cuentan como actividad; se usan para revisar urgencias
  const [otrosLineas, setOtrosLineas] = useState<RipsRecord[]>([]);
  useEffect(() => { if (registros.length === 0) setOtrosLineas([]); }, [registros.length]);
  const [usuariosMap, setUsuariosMap] = useState<Map<string, UserRecord>>(new Map());
  const [maestro, setMaestro] = useState<Map<string, MaestroCupItem>>(new Map());
  
  const [isProcessing, setIsProcessing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [message, setMessage] = useState<{type: 'success' | 'error' | 'info', text: string} | null>(null);
  const [supabaseStatus, setSupabaseStatus] = useState<'ok' | 'error' | 'checking' | 'unknown'>('unknown');
  const [serverPing, setServerPing] = useState<{ ms: number | null; status: 'ok'|'error'|'checking'; checkedAt: string; totalRecords: number | null } | null>(null);
  const [serverMetrics, setServerMetrics] = useState<{ ram: { used: number; total: number; pct: number }; disk: { used: string; total: string; pct: number }; ts: string } | null>(null);
  
  // Modal State
  const [showDuplicates, setShowDuplicates] = useState(false);

  // Search State
  const [searchTerm, setSearchTerm] = useState("");

  // File Selection State
  const [ripsFileNames, setRipsFileNames] = useState<string[]>([]);
  const [cupsFileName, setCupsFileName] = useState<string>('');
  const [jsonFileNames, setJsonFileNames] = useState<string[]>([]);

  // Tab Navigation
  const [activeTab, setActiveTab] = useState<'dashboard' | 'mantenimiento' | 'actas' | 'reportes' | 'renuncias'>('dashboard');
  const [maintTab, setMaintTab] = useState<'prestadores' | 'cups' | 'servicios' | 'usuarios' | 'monitor'>('prestadores');

  // Mantenimiento – Prestadores  (lazy init from localStorage — avoids save-before-load race)
  const [prestadores, setPrestadores] = useState<Prestador[]>(() => {
    try {
      const s = localStorage.getItem('prestadores');
      if (!s) return [];
      const raw: Prestador[] = JSON.parse(s);
      // Dedup by id, then by NIT + contrato + régimen (keep last)
      const byId = new Map<string, Prestador>(); raw.forEach(p => byId.set(p.id, p));
      const byNitContrato = new Map<string, Prestador>();
      [...byId.values()].forEach(p => byNitContrato.set(clavePrestador(p), p));
      const clean = [...byNitContrato.values()].map(p =>
        p.tipoContrato ? p : { ...p, tipoContrato: 'ASISTENCIAL' as const }
      );
      localStorage.setItem('prestadores', JSON.stringify(clean));
      return clean;
    } catch { return []; }
  });
  const [showPrestForm, setShowPrestForm] = useState(false);
  const [editPrest, setEditPrest] = useState<Prestador | null>(null);
  const [ofrecerComplementario, setOfrecerComplementario] = useState<Omit<Prestador,'id'> | null>(null);
  const [showRegimenes, setShowRegimenes] = useState(false); // ventana "Cada contrato con sus dos regímenes"
  const [prestForm, setPrestForm] = useState<Omit<Prestador, 'id'>>({
    nombre: '', nit: '', departamento: '', municipio: '', contrato: '', vigencia: '', regimen: 'SUBSIDIADO', repLegalIPS: '',
    metas: []
  });

  // Mantenimiento – Custom CUPS
  const [customCupsList, setCustomCupsList] = useState<CustomCupsEntry[]>([]);
  const [editingCups, setEditingCups] = useState<string | null>(null); // cups code being edited
  const [expandedNits, setExpandedNits] = useState<Set<string>>(new Set());
  const [editCupsEntry, setEditCupsEntry] = useState<CustomCupsEntry>({ cups: '', nombre: '', tipo: '' });
  const [newCupsEntry, setNewCupsEntry] = useState<CustomCupsEntry>({ cups: '', nombre: '', tipo: '' });

  // Mantenimiento – Servicios
  const [newTipoInput, setNewTipoInput] = useState('');

  // Actas  (lazy init from localStorage)
  const [actas, setActas] = useState<Acta[]>(() => {
    try {
      const s = localStorage.getItem('actas');
      if (!s) return [];
      const raw: Acta[] = JSON.parse(s);
      // Migrate: consolidate old PAI actas that have individual vaccine services
      const migrated = raw.map(acta => {
        const paiServs = acta.servicios.filter((sv: ActaServicio) => TIPOS_PAI.includes(sv.tipo));
        if (paiServs.length <= 1) return acta; // nothing to consolidate
        const totalProg = paiServs.reduce((sum: number, sv: ActaServicio) => sum + sv.programado, 0);
        const totalEjec = paiServs.reduce((sum: number, sv: ActaServicio) => sum + sv.ejecutado, 0);
        return { ...acta, servicios: [{ tipo: 'PAI', programado: totalProg, ejecutado: totalEjec }] };
      });
      const clean = deduplicarActas(migrated);
      localStorage.setItem('actas', JSON.stringify(clean));
      return clean;
    } catch { return []; }
  });
  const [showActaModal, setShowActaModal] = useState(false);  // floating modal (from dashboard)
  const [editingActa, setEditingActa] = useState<Acta | null>(null);
  const [inlineActa, setInlineActa] = useState<Acta | null>(null); // inline editor in Actas tab
  const [selectedDashPrestador, setSelectedDashPrestador] = useState<string | null>(null);
  const [dashExpandedNits, setDashExpandedNits] = useState<Set<string>>(new Set());
  const [radExpandedNits, setRadExpandedNits] = useState<Set<string>>(new Set());
  const [monitorPreviewActa, setMonitorPreviewActa] = useState<Acta | null>(null);
  const [radData, setRadData] = useState<{ contratos: any[]; registros: any[]; consultas?: any[]; ts?: string } | null>(null);
  const [radFetching, setRadFetching] = useState(false);
  const [radError, setRadError] = useState<string | null>(null);
  const [radLastFetch, setRadLastFetch] = useState<string | null>(null);
  const [radEvaluando, setRadEvaluando] = useState<string | null>(null);
  const [radFilesReady, setRadFilesReady] = useState<{ contrato: string; reg: string; prestador: string; files: File[]; meses: string[]; pFound: any; periodoStr: string } | null>(null);
  const [radSelector, setRadSelector] = useState<{ c: any; reg: string; selMeses: Set<string>; pFound?: any } | null>(null);
  const [radSearch, setRadSearch] = useState('');
  const [radPreview, setRadPreview] = useState<{ c: any; reg: string; t: any; pFound: any } | null>(null);
  const [searchPrestador, setSearchPrestador] = useState('');
  const [filterContrato, setFilterContrato] = useState('');
  const [filterRegimen, setFilterRegimen] = useState('');
  const [prestSearch, setPrestSearch] = useState('');
  const [showPrestDropdown, setShowPrestDropdown] = useState(false);
  const [maintPrestQ, setMaintPrestQ] = useState('');

  // Renuncias
  const [renuncias, setRenuncias] = useState<Renuncia[]>(() => {
    try { const s = localStorage.getItem('renuncias'); return s ? JSON.parse(s) : []; } catch { return []; }
  });
  const [showRenunciaForm, setShowRenunciaForm] = useState(false);
  const [editingRenuncia, setEditingRenuncia] = useState<Renuncia | null>(null);
  const [renunciaSearch, setRenunciaSearch] = useState('');
  const [renunciaFiltroEstado, setRenunciaFiltroEstado] = useState('');
  const [renunciaFiltroMotivo, setRenunciaFiltroMotivo] = useState('');
  const [renunciaFiltroPrestador, setRenunciaFiltroPrestador] = useState('');
  const RENUNCIA_BLANK: Omit<Renuncia, 'id' | 'createdAt'> = {
    prestadorId: '', nit: '', contrato: '', regimen: 'SUBSIDIADO',
    periodoEvaluado: '', fechaRegistro: new Date().toISOString().split('T')[0],
    numeroCaso: '', documentoPaciente: '', nombrePaciente: '',
    tipoServicio: '', motivoRenuncia: 'VOLUNTARIA', observaciones: '',
    estadoGestion: 'PENDIENTE', responsable: '',
  };
  const [renunciaForm, setRenunciaForm] = useState<Omit<Renuncia, 'id' | 'createdAt'>>(RENUNCIA_BLANK);

  // Monitor de recursos
  const [monitorStats, setMonitorStats] = useState<{
    heapUsed: number; heapTotal: number; heapLimit: number;
    lsUsed: number; lsKeys: { key: string; size: number }[];
    storageQuota: number; storageUsage: number;
    uptime: number;
  } | null>(null);

  // Firmas y funcionarios globales (persistidos en localStorage)
  const [funcionarios, setFuncionarios] = useState<string[]>(() => {
    try { const s = localStorage.getItem('funcionarios'); return s ? JSON.parse(s) : []; } catch { return []; }
  });
  const [firmasGlobales, setFirmasGlobales] = useState<{ repLegalEPSI: string; coordinador: string; lugarActa: string }>(() => {
    try { const s = localStorage.getItem('firmasGlobales'); return s ? JSON.parse(s) : { repLegalEPSI: '', coordinador: '', lugarActa: '' }; } catch { return { repLegalEPSI: '', coordinador: '', lugarActa: '' }; }
  });

  // Auth State
  const [users, setUsers] = useState<AppUser[]>(() => {
    try { const s = localStorage.getItem('appUsers'); return s ? JSON.parse(s) : DEFAULT_USERS; } catch { return DEFAULT_USERS; }
  });
  const [currentUser, setCurrentUser] = useState<AppUser | null>(() => {
    try { const s = sessionStorage.getItem('currentUser'); return s ? JSON.parse(s) : null; } catch { return null; }
  });

  // User form state (for admin user management)
  const [showUserForm, setShowUserForm] = useState(false);
  const [editUser, setEditUser] = useState<AppUser | null>(null);
  const [userForm, setUserForm] = useState<{ username: string; password: string; nombre: string; role: 'admin' | 'general'; permissions: string[] }>({ username: '', password: '', nombre: '', role: 'general', permissions: ['dashboard','carga','prestadores','actas'] });

  // Cambiar contraseña propia
  const [showChangePw, setShowChangePw] = useState(false);
  const [changePwForm, setChangePwForm] = useState({ current: '', next: '', confirm: '' });
  const [changePwError, setChangePwError] = useState('');
  const [showChangePwFields, setShowChangePwFields] = useState({ current: false, next: false, confirm: false });

  // Prestador detectado en RIPS
  const [detectedPrestadorId, setDetectedPrestadorId] = useState<string | null>(null);

  // Pagination State
  const [pagePat, setPagePat] = useState(1);
  const [pageCup, setPageCup] = useState(1);
  const [pageRips, setPageRips] = useState(1);
  const ITEMS_PER_PAGE = 20;

  // --- Theme Effect ---
  useEffect(() => {
    const root = window.document.documentElement;
    root.classList.remove('light', 'dark');
    root.classList.add(theme);
    localStorage.setItem('theme', theme);
  }, [theme]);

  const toggleTheme = () => setTheme(prev => prev === 'dark' ? 'light' : 'dark');

  // --- Persistence ---
  useEffect(() => {
    const initData = async () => {
      try {
        // Load Config
        const config = await StorageService.getConfig();
        if (config) {
          if (config.metas && config.metas.length > 0) {
            // Keep ALL saved types (including custom), add missing defaults
            const savedMap = new Map(config.metas.map((m: ServiceTypeMeta) => [m.type, m]));
            const defaultEntries = TIPOS_SERVICIOS_DEFAULT.map(t =>
              savedMap.get(t) ?? { type: t, monthlyGoal: 0, active: true }
            );
            const customEntries = config.metas.filter((m: ServiceTypeMeta) => !TIPOS_SERVICIOS_DEFAULT.includes(m.type));
            setMetas([...defaultEntries, ...customEntries]);
          }
          if (config.scale) setScale(config.scale);
        }

        // Load Custom CUPS
        const savedCustomCups = localStorage.getItem('customCups');
        if (savedCustomCups) setCustomCupsList(JSON.parse(savedCustomCups));

        // Siempre sincronizar desde Supabase (fuente de verdad)
        const cloudKeys = ['prestadores', 'actas', 'appUsers', 'funcionarios', 'firmasGlobales', 'customCups', 'renuncias'];
        const cloudData = await CloudStorage.getAll(cloudKeys);
        {
          const rawP: Prestador[] = cloudData['prestadores'] || [];
          const localP: Prestador[] = (() => { try { const s = localStorage.getItem('prestadores'); return s ? JSON.parse(s) : []; } catch { return []; } })();
          // Fusionar cloud + local: el cloud tiene prioridad en caso de mismo ID (versión más reciente)
          const byIdP = new Map<string, Prestador>();
          [...localP, ...rawP].forEach(p => byIdP.set(p.id, p)); // rawP va segundo → sobreescribe local
          const byNitContratoP = new Map<string, Prestador>();
          [...byIdP.values()].forEach(p => byNitContratoP.set(clavePrestador(p), p));
          const cleanP = [...byNitContratoP.values()].map(p =>
            p.tipoContrato ? p : { ...p, tipoContrato: 'ASISTENCIAL' as const }
          );
          setPrestadores(cleanP); localStorage.setItem('prestadores', JSON.stringify(cleanP));
          CloudStorage.set('prestadores', cleanP);
        }
        if (cloudData['actas']?.length > 0) {
          // Guardar respaldo antes de procesar nube (protección contra hard-refresh)
          const local: Acta[] = (() => { try { const s = localStorage.getItem('actas'); return s ? JSON.parse(s) : []; } catch { return []; } })();
          // Fusionar: si la nube tiene actas que el local no tiene (y viceversa), conservar todas
          const merged = new Map<string, Acta>();
          [...(cloudData['actas'] as Acta[]), ...local].forEach(a => {
            const ex = merged.get(a.id);
            const pct = (x: Acta) => { const p = x.servicios.reduce((s, sv) => s + sv.programado, 0); const e = x.servicios.reduce((s, sv) => s + Math.min(sv.ejecutado, sv.programado), 0); return p > 0 ? e / p : 0; };
            if (!ex || pct(a) > pct(ex)) merged.set(a.id, a);
          });
          const migratedCloud = [...merged.values()].map(acta => {
            const paiServs = acta.servicios.filter((sv: ActaServicio) => TIPOS_PAI.includes(sv.tipo));
            if (paiServs.length <= 1) return acta;
            const totalProg = paiServs.reduce((sum: number, sv: ActaServicio) => sum + sv.programado, 0);
            const totalEjec = paiServs.reduce((sum: number, sv: ActaServicio) => sum + sv.ejecutado, 0);
            return { ...acta, servicios: [{ tipo: 'PAI', programado: totalProg, ejecutado: totalEjec }] };
          });
          const cleanCloud = deduplicarActas(migratedCloud);
          setActas(cleanCloud);
          localStorage.setItem('actas', JSON.stringify(cleanCloud));
          // Solo actualizar backup si el resultado tiene >= actas que el respaldo actual
          const existingBackupRaw = localStorage.getItem('actas_backup');
          const existingBackupCount = existingBackupRaw ? (() => { try { return JSON.parse(existingBackupRaw).length; } catch { return 0; } })() : 0;
          if (cleanCloud.length >= existingBackupCount) {
            localStorage.setItem('actas_backup', JSON.stringify(cleanCloud));
          }
          CloudStorage.set('actas', cleanCloud);
        }
        if (cloudData['appUsers']?.length > 0) { setUsers(cloudData['appUsers']); localStorage.setItem('appUsers', JSON.stringify(cloudData['appUsers'])); }
        if (cloudData['funcionarios']?.length > 0) { setFuncionarios(cloudData['funcionarios']); localStorage.setItem('funcionarios', JSON.stringify(cloudData['funcionarios'])); }
        if (cloudData['firmasGlobales'] && Object.keys(cloudData['firmasGlobales']).length > 0) { setFirmasGlobales(cloudData['firmasGlobales']); localStorage.setItem('firmasGlobales', JSON.stringify(cloudData['firmasGlobales'])); }
        if (cloudData['customCups']?.length > 0) { setCustomCupsList(cloudData['customCups']); localStorage.setItem('customCups', JSON.stringify(cloudData['customCups'])); }
        if (cloudData['renuncias']?.length > 0) { setRenuncias(cloudData['renuncias']); localStorage.setItem('renuncias', JSON.stringify(cloudData['renuncias'])); }

        // A partir de aquí, los cambios de estado sí se guardan en Supabase
        cloudInitialized.current = true;

        // Note: prestadores and actas are loaded via lazy useState initializers above

        // Load Session
        const session = await StorageService.loadSessionData();
        if (session) {
          setRegistros(session.registros);
          // Rehydrate Map
          const uMap = new Map<string, UserRecord>();
          session.usuarios.forEach(u => uMap.set(u.id, u));
          setUsuariosMap(uMap);
          setMessage({ type: 'info', text: 'Datos restaurados (Servidor/Local).' });
        }
      } catch (error) {
        console.error("Error initializing data:", error);
      }
    };
    initData();
  }, []);

  // Auto-sync desde Supabase cada 60 segundos para ver cambios de otros usuarios
  useEffect(() => {
    const poll = async () => {
      if (!cloudInitialized.current) return;
      try {
        const keys = ['prestadores', 'actas', 'appUsers', 'funcionarios', 'firmasGlobales', 'customCups', 'renuncias'];
        const data = await CloudStorage.getAll(keys);
        if (data['prestadores']?.length > 0 || true) {
          setPrestadores(prev => {
            const cloud: Prestador[] = data['prestadores'] || [];
            const cloudIds = new Set(cloud.map((p: Prestador) => p.id));
            // Fusionar: cloud tiene prioridad (versión editada desde otro PC), pero conservar locales únicos
            const byId = new Map<string, Prestador>();
            [...prev, ...cloud].forEach(p => byId.set(p.id, p)); // cloud va segundo → gana en conflicto
            const byNitContrato = new Map<string, Prestador>();
            [...byId.values()].forEach(p => byNitContrato.set(clavePrestador(p), p));
            const result = [...byNitContrato.values()].map(p =>
              p.tipoContrato ? p : { ...p, tipoContrato: 'ASISTENCIAL' as const }
            );
            const hasLocalOnly = prev.some(p => !cloudIds.has(p.id));
            const sameIds = result.length === prev.length && result.every(p => prev.find(pp => pp.id === p.id));
            if (sameIds && !hasLocalOnly) return prev;
            localStorage.setItem('prestadores', JSON.stringify(result));
            return result;
          });
        }
        if (data['actas']?.length > 0 || true) {
          setActas(prev => {
            const cloudA: Acta[] = data['actas'] || [];
            if (cloudA.length === 0) return prev;
            const cloudIds = new Set(cloudA.map((a: Acta) => a.id));
            const merged = new Map<string, Acta>();
            // Prev primero (puede tener renumeraciones), cloud encima para actas nuevas de otros PCs
            [...prev, ...cloudA].forEach(a => { if (!merged.has(a.id)) merged.set(a.id, a); });
            // Deduplicar el merge para que actas eliminadas no vuelvan de la nube
            const result = deduplicarActas([...merged.values()]);
            const hasLocalOnly = prev.some(a => !cloudIds.has(a.id));
            if (result.length === prev.length && !hasLocalOnly) return prev;
            localStorage.setItem('actas', JSON.stringify(result));
            // Subir resultado limpio a la nube para que el próximo poll no restaure eliminadas
            if (result.length < prev.length || result.some((a, i) => a.numero !== (prev[i]?.numero))) {
              setTimeout(() => { if (cloudInitialized.current) CloudStorage.set('actas', result); }, 500);
            }
            return result;
          });
        }
        if (data['appUsers']?.length > 0) setUsers(u => JSON.stringify(data['appUsers']) !== JSON.stringify(u) ? data['appUsers'] : u);
        if (data['funcionarios']?.length > 0) setFuncionarios(f => JSON.stringify(data['funcionarios']) !== JSON.stringify(f) ? data['funcionarios'] : f);
        if (data['firmasGlobales'] && Object.keys(data['firmasGlobales']).length > 0) setFirmasGlobales(f => JSON.stringify(data['firmasGlobales']) !== JSON.stringify(f) ? data['firmasGlobales'] : f);
        if (data['customCups']?.length > 0) setCustomCupsList(c => JSON.stringify(data['customCups']) !== JSON.stringify(c) ? data['customCups'] : c);
        if (data['renuncias']?.length > 0) setRenuncias(r => JSON.stringify(data['renuncias']) !== JSON.stringify(r) ? data['renuncias'] : r);
      } catch { /* silencioso */ }
    };
    const id = setInterval(poll, 60000);
    return () => clearInterval(id);
  }, []);

  // Supabase health check — runs every 2 minutes
  useEffect(() => {
    const check = async () => {
      setSupabaseStatus('checking');
      try {
        const result = await CloudStorage.get('__health_ping__');
        // Any non-null or null response (but no exception) means Supabase is reachable
        void result;
        setSupabaseStatus('ok');
      } catch {
        setSupabaseStatus('error');
      }
    };
    check();
    const id = setInterval(check, 120000);
    return () => clearInterval(id);
  }, []);

  // Ping Contabo VPS — mide latencia y obtiene métricas del servidor
  useEffect(() => {
    const PB_URL = 'https://evaluacion-db.duckdns.org';
    const now = () => new Date().toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const check = async () => {
      setServerPing(prev => ({ ms: prev?.ms ?? null, status: 'checking', checkedAt: prev?.checkedAt ?? '', totalRecords: prev?.totalRecords ?? null }));
      const t0 = performance.now();
      try {
        const res = await fetch(`${PB_URL}/api/health`, { cache: 'no-store' });
        const ms = Math.round(performance.now() - t0);
        const ts = now();
        if (res.ok) {
          let totalRecords: number | null = null;
          try {
            const r = await fetch(`${PB_URL}/api/collections/app_storage/records?perPage=1`, { cache: 'no-store' });
            if (r.ok) { const d = await r.json(); totalRecords = d.totalItems ?? null; }
          } catch { /* sin acceso anónimo */ }
          setServerPing({ ms, status: 'ok', checkedAt: ts, totalRecords });
          // Intentar leer métricas del servidor (requiere configuración en el VPS)
          try {
            const mr = await fetch(`${PB_URL}/metrics.json`, { cache: 'no-store' });
            if (mr.ok) setServerMetrics(await mr.json());
          } catch { /* endpoint no configurado aún */ }
        } else {
          setServerPing({ ms, status: 'error', checkedAt: ts, totalRecords: null });
        }
      } catch {
        setServerPing({ ms: null, status: 'error', checkedAt: now(), totalRecords: null });
      }
    };
    check();
    const id = setInterval(check, 60000);
    return () => clearInterval(id);
  }, []);

  // Auto-cargar datos de radicación al abrir el Dashboard, el Monitor o el formulario de prestador (admin).
  // Se refresca cada 15 min y al volver a la pestaña del navegador, para no evaluar con datos viejos.
  const radLastFetchAt = React.useRef(0);
  useEffect(() => {
    if (currentUser?.role !== 'admin') return;
    const onDash = activeTab === 'dashboard';
    const onMonitor = activeTab === 'mantenimiento' && maintTab === 'monitor';
    if (!onDash && !onMonitor && !showPrestForm && !showRegimenes) return;
    const fetchRad = () => {
      radLastFetchAt.current = Date.now();
      setRadFetching(true); setRadError(null);
      fetch('https://radicacion.vercel.app/api/evaluar', { headers: { 'x-token': 'DUSAKAWI-RIPS-2026' }, cache: 'no-store' })
        .then(r => r.ok ? r.json() : r.text().then(t => Promise.reject(`Error ${r.status}: ${t}`)))
        .then(d => { setRadData(d); setRadLastFetch(new Date().toLocaleTimeString('es-CO')); })
        .catch((e: any) => setRadError(String(e?.message || e)))
        .finally(() => setRadFetching(false));
    };
    const viejo = Date.now() - radLastFetchAt.current > 15 * 60 * 1000;
    if ((!radData || viejo) && !radFetching) fetchRad();
    const id = setInterval(fetchRad, 15 * 60 * 1000);
    const alVolver = () => {
      if (document.visibilityState === 'visible' && Date.now() - radLastFetchAt.current > 5 * 60 * 1000) fetchRad();
    };
    document.addEventListener('visibilitychange', alVolver);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', alVolver); };
  }, [activeTab, maintTab, showPrestForm, showRegimenes]);

  // Auto-actualizar scale según meses detectados en los RIPS cargados
  useEffect(() => {
    // Si viene del panel de radicación, usar el número exacto de meses descargados
    // Solo consumir el ref cuando ya hay registros (evita consumirlo con el vaciado previo)
    if (radForcedScale.current !== null && registros.length > 0) {
      setScale(radForcedScale.current);
      radForcedScale.current = null;
    } else if (radForcedScale.current === null) {
      const monthSet = new Set<string>();
      registros.forEach(r => {
        if (r.fecha && /^\d{4}-\d{2}/.test(r.fecha)) monthSet.add(r.fecha.substring(0, 7));
      });
      const n = monthSet.size;
      if (n > 0) setScale(n);
    }
    // Generar acta pendiente desde panel de radicación
    if (radPendingActa.current && registros.length > 0) {
      const pending = radPendingActa.current;
      radPendingActa.current = null;
      // pending puede ser {pFound, reg} (nuevo) o Prestador directo (legacy)
      const pFound = pending?.pFound ?? pending;
      if (pending?.reg) radForcedReg.current = pending.reg === 'RC' ? 'CONTRIBUTIVO' : 'SUBSIDIADO';
      handleGenerarActa(pFound);
    }
  }, [registros]);

  // Alerta de pendientes cuando se cargan datos de radicación (mismas reglas que el panel)
  useEffect(() => {
    if (!radData || currentUser?.role !== 'admin') return;
    let pend = 0;
    (radData.contratos || []).filter((c: any) => radContratoRegistrado(c)).forEach((c: any) => {
      ['RS', 'RC'].forEach(reg => RAD_TRIMS.forEach(t => {
        if (radTrimCompleto(c.contrato, t, reg) && !radActaDeTrim(c.contrato, c.nit, reg, t)) pend++;
      }));
    });
    if (pend > 0) {
      setMessage({ type: 'info', text: `⚠️ Hay ${pend} trimestre${pend !== 1 ? 's' : ''} pendiente${pend !== 1 ? 's' : ''} de evaluación en el módulo de radicación.` });
    }
  }, [radData, actas, prestadores]);

  // Reset pagination when data changes
  useEffect(() => {
    setPagePat(1);
    setPageCup(1);
    setPageRips(1);
  }, [registros]);

  // Reset Rips pagination on search
  useEffect(() => {
    setPageRips(1);
  }, [searchTerm]);

  // Actas ligadas al registro del otro régimen → al registro de su régimen (idempotente; se guarda vía el efecto de actas)
  useEffect(() => {
    if (actas.length === 0 || prestadores.length === 0) return;
    const { actas: nuevas, movidas } = reasignarActasPorRegimen(actas, prestadores);
    if (movidas > 0) {
      setActas(nuevas);
      setMessage({ type: 'info', text: `🔀 ${movidas} acta${movidas !== 1 ? 's' : ''} pasada${movidas !== 1 ? 's' : ''} al contrato de su régimen (estaba${movidas !== 1 ? 'n' : ''} ligada${movidas !== 1 ? 's' : ''} al registro del otro régimen).` });
    }
  }, [actas, prestadores]);

  // Deduplicación automática de actas: si hay duplicados, limpia y guarda
  useEffect(() => {
    if (deduplicandoActas.current) { deduplicandoActas.current = false; return; }
    const clean = deduplicarActas(actas);
    if (clean.length < actas.length) {
      const eliminadas = actas.length - clean.length;
      deduplicandoActas.current = true;
      setActas(clean);
      // Guardar inmediatamente en la nube para que el poll no restaure los eliminados
      if (cloudInitialized.current) CloudStorage.set('actas', clean);
      localStorage.setItem('actas', JSON.stringify(clean));
      setMessage({ type: 'info', text: `🧹 Se eliminaron ${eliminadas} acta${eliminadas !== 1 ? 's' : ''} repetida${eliminadas !== 1 ? 's' : ''} del mismo contrato, régimen y período (se conservó la real sobre la histórica y, entre reales, la de mayor %).` });
    }
  }, [actas]);

  // Auto-load acta template when switching to Actas tab
  useEffect(() => {
    if (activeTab !== 'actas') return;
    if (inlineActa) return;
    if (actas.length > 0) {
      setInlineActa(sanitizeActaServicios({ ...actas[actas.length - 1] }));
    } else {
      setInlineActa(makeBlankActa());
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  // Auto-dismiss non-error messages after 5s
  useEffect(() => {
    if (message && message.type !== 'error') {
      const timer = setTimeout(() => setMessage(null), 5000);
      return () => clearTimeout(timer);
    }
  }, [message]);

  // Save config when changed
  useEffect(() => {
    const timer = setTimeout(() => {
      StorageService.saveConfig(metas, scale);
    }, 1000);
    return () => clearTimeout(timer);
  }, [metas, scale]);

  // Monitor de recursos — actualiza cada segundo cuando la pestaña está activa
  useEffect(() => {
    const startTime = Date.now();
    const collect = async () => {
      const mem = (performance as any).memory;
      const lsKeys = Object.keys(localStorage).map(k => {
        const val = localStorage.getItem(k) || '';
        return { key: k, size: new Blob([val]).size };
      }).sort((a, b) => b.size - a.size);
      const lsUsed = lsKeys.reduce((s, k) => s + k.size, 0);
      let storageQuota = 0, storageUsage = 0;
      try {
        const est = await navigator.storage.estimate();
        storageQuota = est.quota || 0;
        storageUsage = est.usage || 0;
      } catch {}
      setMonitorStats({
        heapUsed: mem?.usedJSHeapSize || 0,
        heapTotal: mem?.totalJSHeapSize || 0,
        heapLimit: mem?.jsHeapSizeLimit || 0,
        lsUsed, lsKeys,
        storageQuota, storageUsage,
        uptime: Math.floor((Date.now() - startTime) / 1000),
      });
    };
    collect();
    const id = setInterval(collect, 1000);
    return () => clearInterval(id);
  }, []);

  // Save prestadores
  useEffect(() => {
    localStorage.setItem('prestadores', JSON.stringify(prestadores));
    if (cloudInitialized.current) CloudStorage.set('prestadores', prestadores);
  }, [prestadores]);

  // Save users
  useEffect(() => {
    localStorage.setItem('appUsers', JSON.stringify(users));
    if (cloudInitialized.current) CloudStorage.set('appUsers', users);
  }, [users]);

  // Save funcionarios y firmas globales
  useEffect(() => {
    localStorage.setItem('funcionarios', JSON.stringify(funcionarios));
    if (cloudInitialized.current) CloudStorage.set('funcionarios', funcionarios);
  }, [funcionarios]);
  useEffect(() => {
    localStorage.setItem('firmasGlobales', JSON.stringify(firmasGlobales));
    if (cloudInitialized.current) CloudStorage.set('firmasGlobales', firmasGlobales);
  }, [firmasGlobales]);

  // Save custom CUPS
  useEffect(() => {
    localStorage.setItem('customCups', JSON.stringify(customCupsList));
    if (cloudInitialized.current) CloudStorage.set('customCups', customCupsList);
  }, [customCupsList]);

  // Save actas + versioned rolling backup (NEVER sobrescribe respaldo con menos actas)
  useEffect(() => {
    localStorage.setItem('actas', JSON.stringify(actas));
    if (actas.length > 0) {
      const existingRaw = localStorage.getItem('actas_backup');
      const existingCount = existingRaw ? (() => { try { return JSON.parse(existingRaw).length; } catch { return 0; } })() : 0;
      if (actas.length >= existingCount) {
        // Rotar versiones: backup → v1, v1 → v2, v2 → v3 (descartamos v3 vieja)
        const v1 = localStorage.getItem('actas_backup_v1');
        const v2 = localStorage.getItem('actas_backup_v2');
        if (v2) localStorage.setItem('actas_backup_v3', v2);
        if (v1) localStorage.setItem('actas_backup_v2', v1);
        if (existingRaw) localStorage.setItem('actas_backup_v1', existingRaw);
        localStorage.setItem('actas_backup', JSON.stringify(actas));
      }
    }
    if (cloudInitialized.current) CloudStorage.set('actas', actas);
  }, [actas]);

  // Save renuncias
  useEffect(() => {
    localStorage.setItem('renuncias', JSON.stringify(renuncias));
    if (cloudInitialized.current) CloudStorage.set('renuncias', renuncias);
  }, [renuncias]);

  // --- Handlers ---

  const handleClearData = async () => {
    if (confirm('¿Limpiar los RIPS cargados? Las actas y prestadores NO se borran.')) {
      setRegistros([]);
      setUsuariosMap(new Map());
      setDetectedPrestadorId(null);
      setRipsFileNames([]);
      setJsonFileNames([]);
      // Reset file inputs
      const ripsInput = document.getElementById('file-rips') as HTMLInputElement;
      const jsonInput = document.getElementById('file-json') as HTMLInputElement;
      if (ripsInput) ripsInput.value = '';
      if (jsonInput) jsonInput.value = '';
      await StorageService.clearData();
      setMessage({ type: 'success', text: 'Base de datos limpia correctamente.' });
    }
  };

  const handleRestoreBackup = () => {
    try {
      // Combinar TODAS las versiones de respaldo para maximizar recuperación
      const backupKeys = ['actas_backup', 'actas_backup_v1', 'actas_backup_v2', 'actas_backup_v3'];
      const allBackupActas: Acta[] = [];
      let foundAny = false;
      backupKeys.forEach(k => {
        try {
          const s = localStorage.getItem(k);
          if (s) { const parsed: Acta[] = JSON.parse(s); if (parsed.length > 0) { allBackupActas.push(...parsed); foundAny = true; } }
        } catch { /* ignore */ }
      });
      if (!foundAny) { setMessage({ type: 'error', text: 'No hay ningún respaldo disponible.' }); return; }
      const merged = new Map<string, Acta>();
      [...actas, ...allBackupActas].forEach(a => merged.set(a.id, a));
      const restored = [...merged.values()];
      setActas(restored);
      if (cloudInitialized.current) CloudStorage.set('actas', restored);
      setMessage({ type: 'success', text: `Respaldo restaurado: ${restored.length} actas recuperadas (${restored.length - actas.length >= 0 ? '+' + (restored.length - actas.length) : restored.length - actas.length} nuevas).` });
    } catch { setMessage({ type: 'error', text: 'Error al leer el respaldo.' }); }
  };

  // Auditoría de la limpieza automática: respaldo local (antes de limpiar) frente a las actas actuales
  const [showLimpieza, setShowLimpieza] = useState(false);
  const limpieza = useMemo(() => {
    if (!showLimpieza) return null;
    const respaldo = new Map<string, Acta>();
    ['actas_backup', 'actas_backup_v1', 'actas_backup_v2', 'actas_backup_v3'].forEach(k => {
      try {
        (JSON.parse(localStorage.getItem(k) || '[]') as Acta[]).forEach(a => { if (a?.id && !respaldo.has(a.id)) respaldo.set(a.id, a); });
      } catch { /* respaldo ilegible: se omite */ }
    });
    const actuales = new Set(actas.map(a => a.id));
    const porClave = new Map<string, Acta>();
    actas.forEach(a => porClave.set(clavePeriodoActa(a), a));
    const eliminadas = [...respaldo.values()]
      .filter(a => !actuales.has(a.id))
      .map(a => ({ acta: a, historica: esActaHistorica(a), conservada: porClave.get(clavePeriodoActa(a)) || null }))
      .sort((x, y) => Number(x.historica) - Number(y.historica) || String(x.acta.contrato || '').localeCompare(String(y.acta.contrato || '')));
    return { respaldo: respaldo.size, eliminadas };
  }, [showLimpieza, actas]);
  const pctActa = (a: Acta) => {
    const tp = (a.servicios || []).reduce((s, x) => s + x.programado, 0);
    const te = (a.servicios || []).reduce((s, x) => s + Math.min(x.ejecutado, x.programado), 0);
    return tp > 0 ? Math.min(Math.round((te / tp) * 100), 100) : 0;
  };
  const recuperarActa = (a: Acta) => {
    setActas(prev => prev.some(x => x.id === a.id) ? prev : [...prev, { ...a, _conservar: true } as Acta]);
    setMessage({ type: 'success', text: `Acta ${a.numero} recuperada (no la volverá a quitar la limpieza automática).` });
  };

  const handleSaveSession = async () => {
    setIsSaving(true);
    try {
      const keys = ['prestadores', 'actas', 'appUsers', 'funcionarios', 'firmasGlobales', 'customCups', 'renuncias'];

      // Paso 1: Descargar la nube PRIMERO para no destruir datos de otros PCs
      const data = await CloudStorage.getAll(keys);

      // Paso 2: Fusionar prestadores (local + nube → dedup por NIT + contrato + régimen)
      const cloudP: Prestador[] = data['prestadores'] || [];
      const byIdP = new Map<string, Prestador>();
      [...prestadores, ...cloudP].forEach(p => byIdP.set(p.id, p)); // nube gana en conflicto de ID
      const byNitContratoP = new Map<string, Prestador>();
      [...byIdP.values()].forEach(p => byNitContratoP.set(clavePrestador(p), p));
      const mergedP = [...byNitContratoP.values()].map(p =>
        p.tipoContrato ? p : { ...p, tipoContrato: 'ASISTENCIAL' as const }
      );

      // Paso 3: Fusionar actas (local + nube)
      const cloudA: Acta[] = data['actas'] || [];
      const mergedAMap = new Map<string, Acta>();
      [...actas, ...cloudA].forEach(a => { if (!mergedAMap.has(a.id)) mergedAMap.set(a.id, a); });
      const mergedA = deduplicarActas([...mergedAMap.values()]);

      // Paso 4: Fusionar renuncias (local + nube, dedup por id)
      const cloudR = (data['renuncias'] as typeof renuncias) || [];
      const mergedRMap = new Map<string, (typeof renuncias)[0]>();
      [...renuncias, ...cloudR].forEach(r => { if (!mergedRMap.has(r.id)) mergedRMap.set(r.id, r); });
      const mergedR = [...mergedRMap.values()];

      // Paso 5: Subir el resultado fusionado a Supabase
      await Promise.all([
        CloudStorage.set('prestadores', mergedP),
        CloudStorage.set('actas', mergedA),
        CloudStorage.set('appUsers', users),
        CloudStorage.set('funcionarios', funcionarios),
        CloudStorage.set('firmasGlobales', firmasGlobales),
        CloudStorage.set('customCups', customCupsList),
        CloudStorage.set('renuncias', mergedR),
        ...(registros.length > 0 ? [StorageService.saveSessionData(registros, Array.from(usuariosMap.values()))] : []),
      ]);

      // Paso 6: Actualizar estado local con el resultado fusionado
      setPrestadores(mergedP); localStorage.setItem('prestadores', JSON.stringify(mergedP));
      setActas(mergedA); localStorage.setItem('actas', JSON.stringify(mergedA));
      setRenuncias(mergedR); localStorage.setItem('renuncias', JSON.stringify(mergedR));
      if (data['appUsers']?.length > 0) { setUsers(data['appUsers']); localStorage.setItem('appUsers', JSON.stringify(data['appUsers'])); }
      if (data['funcionarios']?.length > 0) { setFuncionarios(data['funcionarios']); localStorage.setItem('funcionarios', JSON.stringify(data['funcionarios'])); }
      if (data['firmasGlobales'] && Object.keys(data['firmasGlobales']).length > 0) { setFirmasGlobales(data['firmasGlobales']); localStorage.setItem('firmasGlobales', JSON.stringify(data['firmasGlobales'])); }
      if (data['customCups']?.length > 0) { setCustomCupsList(data['customCups']); localStorage.setItem('customCups', JSON.stringify(data['customCups'])); }

      setMessage({ type: 'success', text: `Sincronizado: ${mergedP.length} prestadores, ${mergedA.length} actas, ${mergedR.length} renuncias` });
    } catch {
      setMessage({ type: 'error', text: 'Error de sincronización. Revise la conexión.' });
    } finally {
      setIsSaving(false);
    }
  };

  // --- Duplicate Management ---

  const handleRemoveDuplicate = (dupId: string) => {
    // dupId format: "paciente|cups|fecha"
    const [pat, cup, date] = dupId.split('|');
    let keptOne = false;
    let removedCount = 0;

    const newRegistros = registros.filter(r => {
      // Is this the duplicate type we are targeting?
      if (r.paciente === pat && r.cups === cup && r.fecha === date) {
        if (!keptOne) {
          keptOne = true; // Keep the first one found
          return true;
        } else {
          removedCount++; // Remove subsequent matches
          return false;
        }
      }
      return true; // Keep unrelated records
    });

    setRegistros(newRegistros);
    setMessage({ type: 'success', text: `Se eliminaron ${removedCount} copias excedentes.` });
  };

  const handleRemoveAllDuplicates = () => {
    if (!confirm("¿Está seguro de eliminar TODOS los registros duplicados? Esta acción dejará solo 1 registro único por cada combinación de Paciente+CUPS+Fecha.")) return;

    const TIPOS_SIN_DUPLICADOS_CLEAN = new Set(['MEDICAMENTOS', 'HOSP BAJA COMPLEJIDAD', 'URGENCIAS BC']);
    const seen = new Set<string>();
    let removedCount = 0;

    const newRegistros = registros.filter(r => {
      // Medicamentos, hospitalización y urgencias no se limpian por duplicados
      if (TIPOS_SIN_DUPLICADOS_CLEAN.has(r.tipo)) return true;
      const key = `${r.paciente}|${r.cups}|${r.fecha}`;
      if (seen.has(key)) {
        removedCount++;
        return false;
      }
      seen.add(key);
      return true;
    });

    setRegistros(newRegistros);
    setMessage({ type: 'success', text: `Limpieza masiva completada. Se eliminaron ${removedCount} registros duplicados.` });
    setShowDuplicates(false);
  };


  // --- Mantenimiento Handlers ---

  const handleSavePrestador = () => {
    if (!prestForm.nombre.trim() || !prestForm.nit.trim()) {
      setMessage({ type: 'error', text: 'Nombre y NIT son obligatorios.' });
      return;
    }
    const formN = { ...prestForm, contrato: limpiarContrato(prestForm.contrato), nit: prestForm.nit.trim().replace(/[\s.]/g, '') };
    const avisos = validarContratoPrestador(formN, editPrest?.id ?? null);
    const errores = avisos.filter(a => a.tipo === 'error');
    if (errores.length) { window.alert(errores.map(e => e.texto).join('\n')); return; }
    const pendientes = avisos.filter(a => a.tipo === 'aviso');
    if (pendientes.length && !window.confirm(
      `Revise el N° de contrato ${formN.contrato} antes de guardar:\n\n• ${pendientes.map(a => a.texto).join('\n• ')}\n\nAceptar = guardar así · Cancelar = corregir`
    )) return;
    if (editPrest) {
      setPrestadores(prev => prev.map(p => p.id === editPrest.id ? { ...formN, id: editPrest.id } : p));
    } else {
      setPrestadores(prev => [...prev, { ...formN, id: Date.now().toString() }]);
    }
    setShowPrestForm(false);
    setEditPrest(null);
    const formGuardado = { ...formN };
    setPrestForm({ nombre: '', nit: '', departamento: '', municipio: '', contrato: '', vigencia: '', regimen: 'SUBSIDIADO', tipoContrato: 'ASISTENCIAL', metas: TIPOS_ASISTENCIAL.map(t => ({ type: t, monthlyGoal: 0, active: true })) });
    setMessage({ type: 'success', text: editPrest ? 'Prestador actualizado.' : 'Prestador creado.' });
    // Ofrecer régimen complementario solo al crear (no al editar)
    if (!editPrest) {
      setOfrecerComplementario(formGuardado);
    }
  };

  const handleDeletePrestador = (id: string) => {
    if (confirm('¿Eliminar este prestador?')) {
      setPrestadores(prev => prev.filter(p => p.id !== id));
    }
  };

  const handleLoadPrestadorMetas = (p: Prestador) => {
    // Si el usuario cambia a un prestador diferente, limpiar RIPS para evitar contaminación cruzada
    if (detectedPrestadorId && detectedPrestadorId !== p.id && registros.length > 0) {
      setRegistros([]);
      setUsuariosMap(new Map());
      setRipsFileNames([]);
      setJsonFileNames([]);
    }
    const savedMap = new Map((p.metas || []).map(m => [m.type, m]));
    // Keep all global types, also include custom types from prestador not in globals
    const globalTypes = new Set(metas.map(m => m.type));
    const merged = metas.map(m => savedMap.get(m.type) ?? { type: m.type, monthlyGoal: 0, active: true });
    const extraFromPrestador = (p.metas || []).filter(m => !globalTypes.has(m.type));
    setMetas([...merged, ...extraFromPrestador]);
    setDetectedPrestadorId(p.id);
    setMessage({ type: 'success', text: `Metas de "${p.nombre}" cargadas.` });
  };

  const handleExportConfig = () => {
    const config = { prestadores, customCups: customCupsList };
    const blob = new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'config_evaluacion_rips.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportConfig = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const data = JSON.parse(ev.target?.result as string);
        if (Array.isArray(data.prestadores)) setPrestadores(data.prestadores.map((p: Prestador) =>
          p.tipoContrato ? p : { ...p, tipoContrato: 'ASISTENCIAL' as const }
        ));
        if (Array.isArray(data.customCups)) setCustomCupsList(data.customCups);
        setMessage({ type: 'success', text: 'Configuración importada correctamente.' });
      } catch {
        setMessage({ type: 'error', text: 'Error al importar el archivo JSON.' });
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleAddCustomCups = () => {
    const code = newCupsEntry.cups.toUpperCase().trim();
    if (!code || !newCupsEntry.tipo) {
      setMessage({ type: 'error', text: 'Código CUPS y Tipo de Servicio son obligatorios.' });
      return;
    }
    setCustomCupsList(prev => {
      const existing = prev.findIndex(e => e.cups === code);
      const entry: CustomCupsEntry = { ...newCupsEntry, cups: code };
      if (existing >= 0) {
        const updated = [...prev];
        updated[existing] = entry;
        return updated;
      }
      return [...prev, entry];
    });
    setNewCupsEntry({ cups: '', nombre: '', tipo: '' });
  };

  const handleDeleteCustomCups = (cups: string) => {
    setCustomCupsList(prev => prev.filter(e => e.cups !== cups));
  };

  const handleAddTipoServicio = () => {
    const t = newTipoInput.trim().toUpperCase();
    if (!t) return;
    if (metas.some(m => m.type === t)) {
      setMessage({ type: 'error', text: `El tipo "${t}" ya existe.` });
      return;
    }
    setMetas(prev => [...prev, { type: t, monthlyGoal: 0, active: true }]);
    setNewTipoInput('');
  };

  const handleDeleteTipoServicio = (tipo: string) => {
    if (TIPOS_SERVICIOS_DEFAULT.includes(tipo)) {
      setMessage({ type: 'error', text: 'Los tipos predeterminados no se pueden eliminar.' });
      return;
    }
    if (confirm(`¿Eliminar el tipo de servicio "${tipo}"?`)) {
      setMetas(prev => prev.filter(m => m.type !== tipo));
    }
  };

  // --- Period Detection ---
  const { periodosDetectados, periodoTexto } = useMemo(() => {
    const monthSet = new Set<string>();
    registros.forEach(r => {
      if (r.fecha && /^\d{4}-\d{2}/.test(r.fecha)) {
        monthSet.add(r.fecha.substring(0, 7));
      }
    });
    const sorted = Array.from(monthSet).sort();
    const periodoTexto = sorted.map(ym => {
      const [year, month] = ym.split('-');
      return `${MESES_NOMBRES_ES[parseInt(month, 10) - 1]} ${year}`;
    }).join(', ');
    return { periodosDetectados: sorted, periodoTexto };
  }, [registros]);

  // --- Acta Handlers ---
  const handleGenerarActa = (p: Prestador) => {
    const prestadorActas = [...new Map<string, Acta>(
      actas.filter(a => a.prestadorId === p.id || (a.nit && a.nit === p.nit && a.contrato === p.contrato))
           .map(a => [a.id, a] as [string, Acta])
    ).values()];

    // Validar: ya existe acta para este prestador en el mismo período
    // Busca primero por contrato exacto, luego por NIT + régimen (contratos con numeración distinta)
    const regimen = (radForcedReg.current || p.regimen || 'SUBSIDIADO').toUpperCase();
    radForcedReg.current = null;
    // Override del panel radicación tiene prioridad: el RIPS puede tener fechas de atención
    // del mes anterior al mes de facturación, lo que causa que periodoTexto quede desfasado.
    const periodoEfectivo = radPeriodoOverride.current || periodoTexto || '';
    // Normalizar: quitar espacios extra y pasar a minúsculas para comparar período
    const normPeriodo = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
    const periodoNorm = normPeriodo(periodoEfectivo);
    const mesesNuevo = mesesDePeriodo(periodoEfectivo).join('|');
    const todasActasMismoPeriodo = actas.filter(a => {
      if (regimenDe(a) !== regimenDe({ regimen })) return false;
      if (!periodoNorm) return false;
      // Coincide si el período escrito es igual o si cubre los mismos meses ("Marzo 2026" = "1T 2026")
      const aNorm = normPeriodo(a.periodoEvaluado || '');
      return aNorm === periodoNorm || (!!mesesNuevo && mesesDePeriodo(a.periodoEvaluado).join('|') === mesesNuevo);
    });
    // Solo actas de ESTE contrato (un NIT puede tener varios contratos); por NIT solo si el acta no tiene contrato
    const actaPeriodoExistente =
      todasActasMismoPeriodo.find(a => !!firmaContrato(a.contrato) && firmaContrato(a.contrato) === firmaContrato(p.contrato)) ||
      (p.nit ? todasActasMismoPeriodo.find(a => !firmaContrato(a.contrato) && normNit(a.nit) === normNit(p.nit)) : undefined);
    if (actaPeriodoExistente) {
      const cumplPct = (() => { const prog = actaPeriodoExistente.servicios.reduce((s, sv) => s + sv.programado, 0); const ejec = actaPeriodoExistente.servicios.reduce((s, sv) => s + Math.min(sv.ejecutado, sv.programado), 0); return prog > 0 ? Math.round(ejec / prog * 100) : 0; })();
      const mismoContrato = actaPeriodoExistente.contrato === p.contrato;
      const reemplazar = window.confirm(
        `⚠️ Ya se cuenta con una evaluación para:\n\n` +
        `  • Prestador: ${p.nombre}\n` +
        `  • NIT: ${p.nit}\n` +
        `  • Contrato registrado: ${actaPeriodoExistente.contrato}${!mismoContrato ? ` (contrato diferente al seleccionado: ${p.contrato})` : ''}\n` +
        `  • Período: ${periodoEfectivo}\n` +
        `  • Régimen: ${regimen}\n` +
        `  • Acta: ${actaPeriodoExistente.numero} (${cumplPct}% cumplimiento)\n\n` +
        `¿Desea reemplazar el acta existente con una nueva evaluación?`
      );
      if (!reemplazar) return;
      setActas(prev => prev.filter(a => a.id !== actaPeriodoExistente.id));
    }

    // Generar número de acta con sufijo basado en trimestre del período evaluado.
    // No se incrementa aunque exista otro acta con ese número (el ID garantiza unicidad real).
    const detectarSufijoTrim = (per: string): string => {
      const p2 = per.toLowerCase();
      if (/julio|agosto|septiembre/.test(p2)) return '3';
      if (/abril|mayo|junio/.test(p2)) return '2';
      if (/octubre|noviembre|diciembre/.test(p2)) return '4';
      if (/enero 2027|febrero 2027/.test(p2)) return '5';
      if (/marzo/.test(p2)) return '1';
      // Sin trimestre detectado: usar secuencial
      let s = prestadorActas.length + 1;
      while (actas.some(a => a.numero === `${p.contrato}-${s}`)) s++;
      return String(s);
    };
    const numero = `${p.contrato}-${detectarSufijoTrim(periodoEfectivo)}`;
    const ripsPertenecenAlPrestador = detectedPrestadorId === p.id;
    const isPAIPrestador = p.tipoContrato === 'PAI';
    const servicios: ActaServicio[] = isPAIPrestador
      ? [{
          tipo: 'PAI',
          programado: p.metas.filter(m => m.active && TIPOS_PAI.includes(m.type))
            .reduce((s, m) => s + m.monthlyGoal * scale, 0),
          ejecutado: ripsPertenecenAlPrestador ? (chartData[0]?.ejecutado || 0) : 0
        }]
      : p.metas.filter(m => m.active && m.monthlyGoal > 0).map(m => {
          const metaActiva = metas.find(x => x.type === m.type);
          const ejecutadoRips = (ripsPertenecenAlPrestador && metaActiva)
            ? (typeCount[m.type] || 0) : 0;
          // Renuencias = registros de la pestaña Renuencias para este contrato, régimen y período
          const perLower = (periodoEfectivo || '').toLowerCase();
          const renuenciasCount = renuncias.filter(r =>
            (r.contrato === p.contrato || String(r.nit) === String(p.nit)) &&
            (r.regimen || 'SUBSIDIADO').toUpperCase() === regimen.toUpperCase() &&
            r.tipoServicio === m.type &&
            !!r.periodoEvaluado && perLower.includes(r.periodoEvaluado.toLowerCase().trim())
          ).length;
          return { tipo: m.type, programado: m.monthlyGoal * scale, ejecutado: ejecutadoRips, renuencias: renuenciasCount };
        });
    if (!ripsPertenecenAlPrestador && registros.length > 0) {
      setMessage({ type: 'info', text: `Los RIPS cargados no corresponden a ${p.nombre}. Los valores ejecutados se muestran en 0. Carga los RIPS de este prestador para ver los datos correctos.` });
    }
    const today = new Date().toISOString().split('T')[0];
    const newActa: Acta = {
      id: Date.now().toString(),
      numero,
      prestadorId: p.id,
      empresa: p.nombre,
      nit: p.nit,
      lugar: firmasGlobales.lugarActa || p.municipio,
      municipio: p.municipio,
      departamento: p.departamento,
      contrato: p.contrato,
      regimen: regimen,
      periodoEvaluado: periodoEfectivo,
      vigencia: p.vigencia || new Date().getFullYear().toString(),
      coordinador: firmasGlobales.coordinador,
      funcionario: funcionarios[0] || '',
      fechaActa: today,
      puntosTratar: 'Revisión y confrontación de resultados del seguimiento a las actividades de recuperación de la salud y atención primaria, reportadas según Anexo No. 12 por la Coordinación de Baja Complejidad',
      objetivo: 'Verificar la ejecución de la efectiva prestación de los servicios, cumplimiento de metas reflejadas en los RIPS cargados y facturas radicadas por parte de los prestadores de la red de atención primaria bajo la modalidad de cápita, según los anexos 11, 13, 14 y 17.',
      desarrolloYConclusiones: 'Se realiza la evaluación de la ejecución de las actividades contenidas en las rutas de atención en salud correspondientes al período evaluado. En donde se evidencia lo relacionado en la gráfica 1.',
      desarrolloConclusionesPost: 'Se verifica la ejecución de las actividades de atención primaria, correspondientes a la vigencia antes mencionada, se aclara que se debe cumplir con mínimo el 100% de las actividades programadas para los servicios Asistenciales, a continuación, se relaciona en la tabla 2. el resultado obtenido:',
      servicios,
      observaciones: '',
      repLegalIPS: p.repLegalIPS || '',
      repLegalEPS: firmasGlobales.repLegalEPSI,
      createdAt: today,
      creadoPor: currentUser.username
    };
    radPeriodoOverride.current = null; // limpiar override
    // Abrir modal de revisión para que el usuario valide y corrija antes de guardar
    setEditingActa(newActa);
    setShowActaModal(true);
  };

  const handleSaveActa = () => {
    if (!editingActa) return false;
    setActas(prev => {
      const idx = prev.findIndex(a => a.id === editingActa.id);
      if (idx >= 0) {
        const updated = [...prev];
        updated[idx] = editingActa;
        return updated;
      }
      return [...prev, editingActa];
    });
    setMessage({ type: 'success', text: `Acta ${editingActa.numero} guardada.` });
  };

  const sanitizeActaServicios = (acta: Acta): Acta => {
    const p = prestadores.find(x => x.id === acta.prestadorId) || prestadores.find(x => x.nit === acta.nit);
    if (!p) return acta;

    // Detect PAI by content (vaccine service types) OR by tipoContrato — robust to old saved data
    const isPAI = p.tipoContrato === 'PAI' || acta.servicios.some(s => TIPOS_PAI.includes(s.tipo));
    if (isPAI) {
      const paiServs = acta.servicios.filter(s => TIPOS_PAI.includes(s.tipo) || s.tipo === 'PAI');
      const alreadySingleEntry = paiServs.length === 1 && paiServs[0].tipo === 'PAI';
      if (!alreadySingleEntry && paiServs.length > 0) {
        const totalProg = paiServs.reduce((sum, s) => sum + s.programado, 0);
        const totalEjec = paiServs.reduce((sum, s) => sum + s.ejecutado, 0);
        return { ...acta, servicios: [{ tipo: 'PAI', programado: totalProg, ejecutado: totalEjec }] };
      }
    }

    const contratados = new Set(p.metas.filter(m => m.active && m.monthlyGoal > 0).map(m => m.type));
    if (isPAI) contratados.add('PAI');
    const serviciosFiltrados = acta.servicios.filter(s => contratados.has(s.tipo));
    if (serviciosFiltrados.length === acta.servicios.length) return acta;
    return { ...acta, servicios: serviciosFiltrados };
  };

  const handleDeleteActa = (id: string) => {
    if (confirm('¿Eliminar esta acta?')) {
      setActas(prev => prev.filter(a => a.id !== id));
    }
  };

  const handleEditActa = (acta: Acta) => {
    setInlineActa(sanitizeActaServicios({ ...acta }));
    setActiveTab('actas');
  };

  const makeBlankActa = (): Acta => {
    const today = new Date().toISOString().split('T')[0];
    return {
      id: Date.now().toString(),
      numero: '',
      prestadorId: '',
      empresa: '',
      nit: '',
      lugar: firmasGlobales.lugarActa || '',
      municipio: '',
      departamento: '',
      contrato: '',
      regimen: 'SUBSIDIADO',
      periodoEvaluado: periodoTexto,
      vigencia: '',
      coordinador: firmasGlobales.coordinador,
      funcionario: funcionarios[0] || '',
      fechaActa: today,
      puntosTratar: 'Revisión y confrontación de resultados del seguimiento a las actividades de recuperación de la salud y atención primaria, reportadas según Anexo No. 12 por la Coordinación de Baja Complejidad',
      objetivo: 'Verificar la ejecución de la efectiva prestación de los servicios, cumplimiento de metas reflejadas en los RIPS cargados y facturas radicadas por parte de los prestadores de la red de atención primaria bajo la modalidad de cápita, según los anexos 11, 13, 14 y 17.',
      desarrolloYConclusiones: 'Se realiza la evaluación de la ejecución de las actividades contenidas en las rutas de atención en salud correspondientes al período evaluado. En donde se evidencia lo relacionado en la gráfica 1.',
      desarrolloConclusionesPost: 'Se verifica la ejecución de las actividades de atención primaria, correspondientes a la vigencia antes mencionada, se aclara que se debe cumplir con mínimo el 100% de las actividades programadas para los servicios Asistenciales, a continuación, se relaciona en la tabla 2. el resultado obtenido:',
      servicios: (() => {
        const dpBlank = detectedPrestadorId ? prestadores.find(p => p.id === detectedPrestadorId) : null;
        if (dpBlank?.tipoContrato === 'PAI') {
          return [{
            tipo: 'PAI',
            programado: metas.filter(m => m.active && TIPOS_PAI.includes(m.type)).reduce((s, m) => s + m.monthlyGoal * scale, 0),
            ejecutado: chartData[0]?.ejecutado || 0
          }];
        }
        return metas.filter(m => m.active).map(m => ({
          tipo: m.type,
          programado: m.monthlyGoal * scale,
          ejecutado: chartData.find(c => c.name === m.type)?.ejecutado || 0
        }));
      })(),
      observaciones: '',
      repLegalIPS: '',
      repLegalEPS: firmasGlobales.repLegalEPSI,
      createdAt: today
    };
  };

  const doSaveInlineActa = (actaToSave: Acta) => {
    setActas(prev => {
      const idx = prev.findIndex(a => a.id === actaToSave.id);
      const next = idx >= 0
        ? prev.map((a, i) => i === idx ? actaToSave : a)
        : [...prev, actaToSave];
      const deduped = [...new Map<string, Acta>(next.map(a => [a.id, a] as [string, Acta])).values()];
      localStorage.setItem('actas', JSON.stringify(deduped));
      return deduped;
    });
    setMessage({ type: 'success', text: `Acta ${actaToSave.numero} guardada.` });
  };

  const handleSaveInlineActa = () => {
    if (!inlineActa) return false;
    let actaToSave = inlineActa;
    if (!actaToSave.numero.trim()) {
      const contrato = actaToSave.contrato || (detectedPrestadorId ? prestadores.find(p => p.id === detectedPrestadorId)?.contrato : '') || 'ACTA';
      const existing = actas.filter(a => a.id !== actaToSave.id && a.contrato === actaToSave.contrato);
      actaToSave = { ...actaToSave, numero: `${contrato}-${existing.length + 1}` };
      setInlineActa(actaToSave);
    }
    // Check for duplicates: mismo número exacto para el mismo prestador y régimen
    // (el número es igual en Subsidiado y Contributivo: sin el régimen se reemplazaba el del otro)
    const dupByNumero = actas.find(a =>
      a.id !== actaToSave.id &&
      a.numero === actaToSave.numero &&
      a.prestadorId === actaToSave.prestadorId &&
      regimenDe(a) === regimenDe(actaToSave)
    );
    // También: mismo prestador + régimen + período (dos actas distintas para mismo contrato+período)
    const dupByPrestPeriodo = actas.find(a =>
      a.id !== actaToSave.id &&
      a.prestadorId === actaToSave.prestadorId &&
      regimenDe(a) === regimenDe(actaToSave) &&
      a.periodoEvaluado === actaToSave.periodoEvaluado
    );
    const dup = dupByNumero || dupByPrestPeriodo;
    if (dup) {
      const pct = (a: Acta) => { const p = a.servicios.reduce((s, sv) => s + sv.programado, 0); const e = a.servicios.reduce((s, sv) => s + Math.min(sv.ejecutado, sv.programado), 0); return p > 0 ? Math.round(e / p * 100) : 0; };
      const motivo = dupByNumero
        ? `Ya existe el acta <strong>${dup.numero}</strong> con el mismo número`
        : `Ya existe el acta <strong>${dup.numero}</strong> para <strong>${dup.empresa}</strong> en el período <strong>${dup.periodoEvaluado}</strong> (${dup.regimen || 'SUBSIDIADO'})`;
      const msg = `${motivo} — cumplimiento actual: ${pct(dup)}%.\n\n¿Deseas sobreescribirla con el acta actual (${pct(actaToSave)}%)?`;
      if (!window.confirm(msg.replace(/<strong>|<\/strong>/g, ''))) return false;
      // Remove the existing duplicate before saving
      setActas(prev => {
        const sin = prev.filter(a => a.id !== dup.id);
        const idx = sin.findIndex(a => a.id === actaToSave.id);
        const next = idx >= 0 ? sin.map((a, i) => i === idx ? actaToSave : a) : [...sin, actaToSave];
        const deduped = [...new Map<string, Acta>(next.map(a => [a.id, a] as [string, Acta])).values()];
        localStorage.setItem('actas', JSON.stringify(deduped));
        return deduped;
      });
      setMessage({ type: 'success', text: `Acta ${actaToSave.numero} guardada (acta anterior reemplazada).` });
      return;
    }
    doSaveInlineActa(actaToSave);
  };

  // --- Auth Handlers ---
  const handleLogout = () => {
    sessionStorage.removeItem('currentUser');
    setCurrentUser(null);
  };

  const handleChangePw = () => {
    setChangePwError('');
    if (!changePwForm.current || !changePwForm.next || !changePwForm.confirm) {
      setChangePwError('Completa todos los campos.'); return;
    }
    if (changePwForm.current !== currentUser!.password) {
      setChangePwError('La contraseña actual es incorrecta.'); return;
    }
    if (changePwForm.next.length < 6) {
      setChangePwError('La nueva contraseña debe tener al menos 6 caracteres.'); return;
    }
    if (changePwForm.next !== changePwForm.confirm) {
      setChangePwError('Las contraseñas nuevas no coinciden.'); return;
    }
    const updated = { ...currentUser!, password: changePwForm.next };
    setUsers(prev => prev.map(u => u.id === currentUser!.id ? updated : u));
    setCurrentUser(updated);
    sessionStorage.setItem('currentUser', JSON.stringify(updated));
    setShowChangePw(false);
    setChangePwForm({ current: '', next: '', confirm: '' });
    setMessage({ type: 'success', text: 'Contraseña actualizada correctamente.' });
  };

  const handleSaveUser = () => {
    const { username, password, nombre, role, permissions } = userForm;
    if (!username.trim() || !password.trim() || !nombre.trim()) return;
    const effectivePerms = role === 'admin' ? undefined : permissions;
    if (editUser) {
      setUsers(prev => prev.map(u => u.id === editUser.id ? { ...u, username: username.trim(), password, nombre: nombre.trim(), role, permissions: effectivePerms } : u));
      if (currentUser?.id === editUser.id) {
        const updated = { ...currentUser, username: username.trim(), password, nombre: nombre.trim(), role, permissions: effectivePerms };
        setCurrentUser(updated);
        sessionStorage.setItem('currentUser', JSON.stringify(updated));
      }
    } else {
      if (users.some(u => u.username === username.trim())) {
        setMessage({ type: 'error', text: 'Ya existe un usuario con ese nombre.' });
        return;
      }
      setUsers(prev => [...prev, { id: Date.now().toString(), username: username.trim(), password, nombre: nombre.trim(), role, permissions: effectivePerms }]);
    }
    setShowUserForm(false);
    setEditUser(null);
    setUserForm({ username: '', password: '', nombre: '', role: 'general', permissions: ['dashboard','carga','prestadores','actas'] });
    setMessage({ type: 'success', text: editUser ? 'Usuario actualizado.' : 'Usuario creado.' });
  };

  const handleDeleteUser = (id: string) => {
    if (id === currentUser?.id) { setMessage({ type: 'error', text: 'No puedes eliminar tu propio usuario.' }); return; }
    if (confirm('¿Eliminar este usuario?')) setUsers(prev => prev.filter(u => u.id !== id));
  };

  // --- Handlers para funcionarios y firmas globales ---
  const handleAddFuncionario = (nombre: string) => {
    const trimmed = nombre.trim();
    if (!trimmed || funcionarios.includes(trimmed)) return;
    setFuncionarios(prev => [...prev, trimmed]);
  };
  const handleRemoveFuncionario = (nombre: string) => {
    setFuncionarios(prev => prev.filter(f => f !== nombre));
  };
  const handleSaveFirmaGlobal = (key: 'repLegalEPSI' | 'coordinador' | 'lugarActa', val: string) => {
    setFirmasGlobales(prev => ({ ...prev, [key]: val }));
  };

  const processFiles = async (ripsFiles: FileList | null, cupsFile: File | null, jsonFiles: FileList | null) => {
    const hasTxt  = ripsFiles && ripsFiles.length > 0;
    const hasJson = jsonFiles && jsonFiles.length > 0;
    if (!hasTxt && !hasJson) {
      setMessage({ type: 'error', text: 'Seleccione archivos RIPS (.txt) o RIPS JSON (.json).' });
      return;
    }

    setIsProcessing(true);
    setMessage(null);

    try {
      // 1. Build optional name/tipo lookup from uploaded Maestro CUPS file
      const cupsFileMap = new Map<string, MaestroCupItem>();
      if (cupsFile) {
        const cupsBuffer = await cupsFile.arrayBuffer();
        const wb = read(cupsBuffer, { type: 'array' });
        const ws = wb.Sheets[wb.SheetNames[0]];
        const rows: any[] = utils.sheet_to_json(ws, { defval: "" });
        rows.forEach(x => {
          const c = String(x["CUPS VIGENTE"] || "").trim().toUpperCase();
          if (c) {
            cupsFileMap.set(c, {
              cups: c,
              tipo: String(x["Tipo Ser"] || "").trim(),
              nombre: String(x["NOMBRE CUPS"] || "").trim()
            });
          }
        });
        setMaestro(cupsFileMap);
      }

      // Build lookup from customCupsList state
      const customMap = new Map<string, MaestroCupItem>();
      customCupsList.forEach(e => customMap.set(e.cups, { cups: e.cups, tipo: e.tipo, nombre: e.nombre }));

      // Priority: CUPS_TIPO_MAP (hardcoded) > customMap > cupsFileMap
      const getTipo = (cups: string): string =>
        CUPS_TIPO_MAP[cups] || customMap.get(cups)?.tipo || cupsFileMap.get(cups)?.tipo || "";

      const getNombre = (cups: string): string =>
        customMap.get(cups)?.nombre || cupsFileMap.get(cups)?.nombre || "";

      const isKnown = (cups: string): boolean =>
        !!CUPS_TIPO_MAP[cups] || customMap.has(cups) || cupsFileMap.has(cups);

      // 2. Process RIPS
      const newRegistros: RipsRecord[] = [];
      const newUsuariosMap = new Map<string, UserRecord>(usuariosMap);
      const newOtrosLineas: RipsRecord[] = [];
      const medDupSet = new Set<string>(); // dedup MEDICAMENTOS por paciente+codigo+fecha

      const getSectionFromFilename = (name: string) => {
        const n = name.toUpperCase().replace(/\.[^.]+$/, ''); // quitar extensión
        // Nombres que empiezan con tipo: US*, AM*, AC*, AP*, AT*
        if (n.startsWith("US")) return "USUARIOS";
        if (n.startsWith("AM")) return "MEDICAMENTOS";
        if (n.startsWith("AC") || n.startsWith("AP") || n.startsWith("AT")) return "SERVICIOS";
        // Nombres tipo NIT+letra+seq: 601T01, 890201C01, 601P02, etc.
        // La letra entre dígitos indica el tipo RIPS
        const m = n.match(/^\d+([A-Z])\d+$/);
        if (m) {
          const t = m[1];
          if (t === 'U') return "USUARIOS";
          if (t === 'M') return "MEDICAMENTOS";
          if (t === 'C' || t === 'P' || t === 'T' || t === 'A') return "SERVICIOS";
        }
        return "";
      };

      for (let i = 0; i < ripsFiles.length; i++) {
        const file = ripsFiles[i];
        const txt = await file.text();
        const lines = txt.split(/\r?\n/);

        // ═══════════════════════════════════════════════════════════════
        // PRE-SCAN AT: busca líneas con código AT (601T01, 601T02, etc.)
        // en TODO el archivo, SIN depender de encabezados de sección.
        // Código AT = 3-4 dígitos + letra T + 2 dígitos (ej: 601T01)
        // ═══════════════════════════════════════════════════════════════
        const atLineSet = new Set<number>();
        for (let li = 0; li < lines.length; li++) {
          const raw = lines[li];
          if (!raw) continue;
          // Buscar código AT como campo separado por coma/tab/pipe
          const hasAtCode = /(?:^|[,|\t])(\d{3,4}T\d{2})(?:[,|\t]|$)/i.test(raw);
          if (!hasAtCode) continue;
          const l = raw.trim();
          const parts = l.includes('\t')
            ? l.split('\t').map(x => x.trim())
            : l.split(',').map(x => x.trim().replace(/[|]$/, ''));
          if (parts.length < 5) continue;
          // Saltar cabeceras
          if (/^bill|^productid|^tipo|^clientid|^nombre/i.test(parts[0])) continue;
          // Encontrar el código AT en los campos
          const cupsAt = parts.find(p => /^\d{3,4}T\d{2}$/i.test(p.trim()))?.trim().toUpperCase() || '';
          if (!cupsAt) continue;
          const cupsIdxAt = parts.findIndex(p => p.trim().toUpperCase() === cupsAt);
          // Nombre: campo siguiente al código
          const nombreAt = (cupsIdxAt >= 0 && parts[cupsIdxAt + 1] && parts[cupsIdxAt + 1].trim().length > 3)
            ? parts[cupsIdxAt + 1].trim() : 'TRASLADO ASISTENCIAL';
          // Cantidad: primer número >0 y <200 después del nombre
          let cantidad = 1;
          for (let pi = cupsIdxAt + 2; pi < parts.length; pi++) {
            const v = parseInt(parts[pi], 10);
            if (!isNaN(v) && v > 0 && v < 200) { cantidad = v; break; }
          }
          // Paciente: tipo doc + número
          const ccIdx = parts.findIndex(p => /^(CC|TI|RC|CE|PA|PE|CN|MS)$/i.test(p.trim()));
          let pacAt = 'SIN_ID';
          if (ccIdx >= 0 && parts[ccIdx + 1]) {
            pacAt = normalizeId(parts[ccIdx + 1].trim());
          }
          if (!pacAt || pacAt.length < 3 || pacAt === 'SIN_ID') {
            // Fallback: primer número 6-11 dígitos (excluye NITs de 12+)
            const found = parts.find(p => /^\d{6,11}$/.test(p.trim()));
            pacAt = normalizeId(found || '') || 'SIN_ID';
          }
          if (pacAt === 'SIN_ID' || pacAt.length < 3) continue;

          const tipoAt = getTipo(cupsAt) || 'TAB';
          const fechaAt = parseDateFromLine(l);
          atLineSet.add(li); // marcar línea como procesada
          for (let q = 0; q < cantidad; q++) {
            newRegistros.push({ cups: cupsAt, paciente: pacAt, tipo: tipoAt,
              nombre: isKnown(cupsAt) ? getNombre(cupsAt) : nombreAt, fecha: fechaAt });
          }
        }

        let section = getSectionFromFilename(file.name);

        // Detectar si es archivo AT por nombre: 601T01, AT, AT01, etc.
        const nameUp = file.name.toUpperCase().replace(/\.[^.]+$/, '');
        const isAtFile = nameUp.startsWith('AT') || /^\d+T\d+$/.test(nameUp);

        // inAtSection: true cuando dentro del archivo hay sección "OTROS SERVICIOS"
        let inAtSection = isAtFile;
        // inUrgenciasSection: true para archivos/secciones de urgencias TXT (∞---- ARCHIVO-URGENCIAS ----∞)
        let inUrgenciasSection = false;

        for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
          // Saltar líneas ya procesadas como AT en el pre-scan
          if (atLineSet.has(lineIdx)) continue;
          const raw = lines[lineIdx];
          const l = raw.trim();
          if (!l) continue;

          const upperLine = l.toUpperCase();

          // Headers tipo ---- ARCHIVO-RIPS-XX ---- o texto genérico de sección
          // Detectar sección AT: encabezado explícito O línea contiene solo texto de sección (sin datos)
          if (upperLine.includes("ARCHIVO-RIPS-AT") || upperLine.includes("OTROS SERVICIOS") ||
              (/RIPS.*AT\b|^.*-\s*AT\s*-.*$/.test(upperLine) && !l.includes(','))) {
            section = "SERVICIOS"; inAtSection = true; inUrgenciasSection = false; continue;
          }
          if (upperLine.includes("ARCHIVO-RIPS-US") ||
              (upperLine.includes("USUARIOS") && (upperLine.includes("*") || upperLine.includes("°") || upperLine.includes("-")))) {
            section = "USUARIOS"; inAtSection = false; inUrgenciasSection = false; continue;
          }
          if (upperLine.includes("ARCHIVO-RIPS-AM") || upperLine.includes("MEDICAMENTOS")) {
            section = "MEDICAMENTOS"; inAtSection = false; inUrgenciasSection = false; continue;
          }
          if (upperLine.includes("ARCHIVO-URGENCIAS") || upperLine.includes("ARCHIVO-RIPS-AU")) {
            // Toggle: primer header activa la sección, el header de cierre la desactiva
            inUrgenciasSection = !inUrgenciasSection; inAtSection = false; section = "URGENCIAS_TXT"; continue;
          }
          if (upperLine.includes("ARCHIVO-RIPS-CT") || upperLine.includes("ARCHIVO-RIPS-AC") ||
              upperLine.includes("ARCHIVO-RIPS-AP") ||
              upperLine.includes("CONSULTAS") || upperLine.includes("PROCEDIMIENTOS")) {
            section = "SERVICIOS"; inAtSection = false; inUrgenciasSection = false; continue;
          }

          let parts: string[] = [];
          if (l.includes('\t') && l.split('\t').length >= 3) {
            // TAB-separado (formato AT/Otros Servicios y algunos RIPS)
            parts = l.split('\t').map(x => x.trim());
          } else if (l.includes(',') && (l.match(/,/g) || []).length >= 3) {
            parts = l.split(',').map(x => x.trim().replace(/[|]$/, ''));
          } else if (l.includes('|')) {
            parts = l.split('|').map(x => x.trim());
          } else {
            continue;
          }

          if (parts.length < 2) continue;

          // Auto-detect USUARIOS only when not in a section with its own structured format.
          // Never run inside MEDICAMENTOS: drug names are truncated to 30 chars and can
          // end with a standalone M/F letter that falsely triggers this heuristic.
          if (section !== "USUARIOS" && section !== "MEDICAMENTOS") {
            const hasDate = /\d{4}-\d{2}-\d{2}|\d{2}\/\d{2}\/\d{4}/.test(l);
            const hasSex = /\b(M|F)\b/i.test(l);
            if (hasDate && hasSex) section = "USUARIOS";
          }

          if (section.includes("USUARIOS")) {
            let idCand = parts[1];
            if (!idCand || !/^\d+$/.test(idCand)) {
              idCand = parts.find(p => /^(?:CC|TI|RC|CE|PA|PE|CN|MS)?-?\d{3,20}$/i.test(p)) || "";
            }
            const id = normalizeId(idCand);
            if (!id || id.length < 3) continue;

            const sexo = (parts.find(p => /^(M|F)$/i.test(p)) || "").toUpperCase();
            const fnac = (parts.find(p => /^\d{4}-\d{2}-\d{2}$/.test(p) || /^\d{2}\/\d{2}\/\d{4}$/.test(p)) || "");
            const posiblesNombre = parts.filter(p => /[A-Za-zÁÉÍÓÚÑ]/.test(p) && !/^(M|F)$/i.test(p) && !/^\d+$/.test(p) && p.length > 2);
            const nombre = posiblesNombre.slice(0, 4).join(" ");

            const prev = newUsuariosMap.get(id) || { id, sexo: "", fnac: "", nombre: "" };
            newUsuariosMap.set(id, { id, sexo: sexo || prev.sexo, fnac: fnac || prev.fnac, nombre: nombre || prev.nombre });
            continue;
          }

          // MEDICAMENTOS section: formato RIPS AM (comma-delimited)
          // Col 2=paciente, Col 6=fechaDispensacion, Col 10=codMedicamento, Col 11=nombre, Col 16=CantidadUnidadMedida
          if (section === "MEDICAMENTOS") {
            const medParts = l.replace(/\|+$/, '').split(',').map((s: string) => s.trim());
            if (medParts.length < 17) continue;
            const pacMed = normalizeId(medParts[2]);
            if (!pacMed || pacMed.length < 3) continue;
            const codMed = (medParts[10] || 'MEDICAM').trim() || 'MEDICAM';
            const nombreMed = (medParts[11] || 'Medicamento').trim();
            // Excluir gases y oxígeno medicinal
            if (/OXIGENO|OXIGEN|GAS\s+MED|OXYGEN/i.test(nombreMed)) continue;
            const fechaMed = (medParts[6] || '').split(' ')[0].split('T')[0] || parseDateFromLine(l);
            const cantidad = Math.max(1, parseInt(medParts[16] || '1', 10) || 1);
            // Dedup por paciente + código + fecha (una dispensación única)
            const dupKey = `${pacMed}|${codMed}|${fechaMed}`;
            if (medDupSet.has(dupKey)) continue;
            medDupSet.add(dupKey);
            for (let q = 0; q < cantidad; q++) {
              newRegistros.push({ cups: codMed, paciente: pacMed, tipo: 'MEDICAMENTOS', nombre: nombreMed, fecha: fechaMed });
            }
            continue;
          }

          // ── Helper: extraer paciente desde una línea AT ──────────────────────
          const extractAtPatient = (lineStr: string, lineParts: string[]): string => {
            // 1. Buscar tipo de documento seguido del número (CC,1124010373)
            const ccIdx = lineParts.findIndex(p => /^(CC|TI|RC|CE|PA|PE|CN|MS)$/i.test(p.trim()));
            if (ccIdx >= 0 && lineParts[ccIdx + 1]) {
              const id = normalizeId(lineParts[ccIdx + 1].trim());
              if (id && id.length >= 3) return id;
            }
            // 2. Fallback: primer número entre 6 y 11 dígitos (excluye NITs de 12+)
            const found = lineParts.find(p => /^\d{6,11}$/.test(p.trim()));
            return normalizeId(found || '') || 'SIN_ID';
          };

          // ── Sección URGENCIAS TXT (∞---- ARCHIVO-URGENCIAS ----∞) ──────────────────
          // Formato: PRESTADOR,TIPO_DOC,ID_PACIENTE,NIT+DATETIME,EDAD,DIAG1,DIAG2,...,|
          if (inUrgenciasSection) {
            const urgParts = l.replace(/\|+$/, '').split(',').map(x => x.trim());
            if (urgParts.length < 3) continue;
            // Columna 2: ID del paciente (puede ser AS/TI/CC/RC/PT)
            const idRaw = urgParts[2] || '';
            const id = normalizeId(idRaw);
            if (!id || id.length < 3) continue;
            // Fecha de ingreso = primera fecha de la línea (viene pegada al código del prestador, sin \b)
            const dateMatch = l.match(/(\d{4}-\d{2}-\d{2})/);
            const fecha = dateMatch ? dateMatch[1] : '';
            // Registrar paciente si no existe
            if (!newUsuariosMap.has(id)) {
              newUsuariosMap.set(id, { id, sexo: '', fnac: '', nombre: '' });
            }
            newRegistros.push({ cups: 'URGBC', paciente: id, tipo: 'URGENCIAS BC', nombre: 'Urgencias Baja Complejidad', fecha });
            continue;
          }

          // ── Sección AT (Otros Servicios): archivo AT o header "OTROS SERVICIOS" dentro ──
          if (inAtSection) {
            if (parts.length < 4) continue;
            // Saltar cabeceras
            if (/^bill|^productid|^tipo|^clientid/i.test(parts[0])) continue;
            {
              const pacO = extractAtPatient(l, parts);
              // Formato RIPS AT: ...,fecha,tipoServicio,código,nombre,cantidad,...
              const fIdx = parts.findIndex(p => /^\d{4}-\d{2}-\d{2}/.test(p));
              const idxO = fIdx >= 0 ? fIdx + 2 : 8;
              const codO = (parts[idxO] || '').toUpperCase();
              const nomO = parts[idxO + 1] || '';
              if (pacO !== 'SIN_ID' && codO) newOtrosLineas.push({ cups: codO, paciente: pacO, tipo: 'OTROS SERVICIOS', nombre: nomO, fecha: parseDateFromLine(l) });
            }
            // Buscar el código AT: primer campo que sea dígito+alfanumérico de 6 chars (ej. 601T01)
            let cupsAt = '';
            let cupsIdx = -1;
            for (let pi = 0; pi < parts.length; pi++) {
              const v = parts[pi].trim().toUpperCase();
              if (/^[0-9][0-9A-Z]{5}$/.test(v)) { cupsAt = v; cupsIdx = pi; break; }
            }
            if (!cupsAt) continue;
            // Nombre del servicio: columna siguiente al código
            const nombreAt = (cupsIdx >= 0 && parts[cupsIdx + 1])
              ? parts[cupsIdx + 1].trim() : 'OTROS SERVICIOS';
            // Cantidad: buscar columna numérica >0 después del nombre
            let cantidad = 1;
            for (let pi = cupsIdx + 2; pi < parts.length; pi++) {
              const v = parseInt(parts[pi], 10);
              if (!isNaN(v) && v > 0 && v < 1000) { cantidad = v; break; }
            }
            const pacAt = extractAtPatient(l, parts);
            if (pacAt === 'SIN_ID' || pacAt.length < 3) continue;
            const tipoAt = getTipo(cupsAt) || 'OTROS SERVICIOS';
            const fechaAt = parseDateFromLine(l);
            for (let q = 0; q < cantidad; q++) {
              newRegistros.push({ cups: cupsAt, paciente: pacAt, tipo: tipoAt, nombre: isKnown(cupsAt) ? getNombre(cupsAt) : nombreAt, fecha: fechaAt });
            }
            continue;
          }

          // ── Archivos normales (AC, AP, CT, etc.) ────────────────────────────
          // Match numeric (890201) or alphanumeric (601T01, 5DS002, 130B01) CUPS codes
          const mC = l.match(/\b([0-9][0-9A-Za-z]{5})\b/);
          if (!mC) continue;
          const cups = mC[1].toUpperCase();

          // ── Fallback AT: detectar códigos AT (601T01, 601T02…) aunque no se haya
          //    activado inAtSection (encabezado distinto, codificación, etc.)
          const isAtCode = /^\d{3,4}[A-Z]\d{2}$/.test(cups);

          if (!isKnown(cups) && !isAtCode) continue;

          if (isAtCode) {
            // Saltar cabeceras
            if (/^bill|^productid|^tipo|^clientid/i.test(parts[0])) continue;
            const cupsIdxFb = parts.findIndex(p => p.trim().toUpperCase() === cups);
            const nombreFb = (cupsIdxFb >= 0 && parts[cupsIdxFb + 1])
              ? parts[cupsIdxFb + 1].trim() : 'TRASLADO / OTRO SERVICIO';
            let cantidadFb = 1;
            for (let pi = (cupsIdxFb >= 0 ? cupsIdxFb : 0) + 2; pi < parts.length; pi++) {
              const v = parseInt(parts[pi], 10);
              if (!isNaN(v) && v > 0 && v < 1000) { cantidadFb = v; break; }
            }
            const pacFb = extractAtPatient(l, parts);
            if (pacFb === 'SIN_ID' || pacFb.length < 3) continue;
            const tipoFb = getTipo(cups) || 'OTROS SERVICIOS';
            const fechaFb = parseDateFromLine(l);
            for (let q = 0; q < cantidadFb; q++) {
              newRegistros.push({ cups, paciente: pacFb, tipo: tipoFb, nombre: isKnown(cups) ? getNombre(cups) : nombreFb, fecha: fechaFb });
            }
            continue;
          }

          const tipo = getTipo(cups);
          if (!tipo) continue;

          const mP = l.match(/\b(?:CC|TI|RC|CE|PA|PE|CN|MS)-?\d{4,15}\b|\b\d{6,15}\b/);
          const pacienteRaw = mP ? mP[0] : "SIN_ID";
          const paciente = normalizeId(pacienteRaw) || "SIN_ID";
          const fecha = parseDateFromLine(l);

          newRegistros.push({ cups, paciente, tipo, nombre: getNombre(cups), fecha });
        }
      }

      // Detectar prestador desde nombre de archivos TXT (solo si no hay uno seleccionado y no hay forzado)
      if (hasTxt && !detectedPrestadorId && !radForcedPrestId.current) {
        for (let i = 0; i < ripsFiles!.length; i++) {
          const name = ripsFiles![i].name.toUpperCase();
          const found = prestadores.find(p => {
            const nitClean = p.nit.replace(/[^0-9]/g, '').slice(0, 9);
            const contratoClean = p.contrato.toUpperCase().replace(/[^A-Z0-9]/g, '');
            return (nitClean && name.includes(nitClean)) || (contratoClean && name.includes(contratoClean));
          });
          if (found) { setDetectedPrestadorId(found.id); break; }
        }
      }
      // Si hay prestador forzado desde el módulo de radicación, aplicarlo ahora
      if (radForcedPrestId.current) {
        setDetectedPrestadorId(radForcedPrestId.current);
        radForcedPrestId.current = null;
      }

      // 3. Process JSON RIPS files
      if (hasJson) {
        for (let i = 0; i < jsonFiles!.length; i++) {
          const file = jsonFiles![i];
          try {
            const text = await file.text();
            const data = JSON.parse(text);
            // Support single object or array of objects
            const docs: any[] = Array.isArray(data) ? data : [data];

            // Detectar prestador desde campos del JSON (solo si no hay uno seleccionado y no hay forzado)
            const normalizeNit = (v: string) => String(v || '').replace(/[^0-9]/g, '').slice(0, 9);
            for (const doc of docs) {
              if (!detectedPrestadorId && !radForcedPrestId.current) {
                const nitDoc = normalizeNit(String(doc.numDocumentoIdObligado || doc.nit || doc.nitPrestador || ''));
                const contratoDoc = String(doc.numContrato || doc.contrato || '').trim().toLowerCase();
                const found = prestadores.find(p => {
                  const nitP = normalizeNit(p.nit);
                  const contratoP = p.contrato.trim().toLowerCase();
                  return (nitDoc && nitP && nitDoc === nitP) || (contratoDoc && contratoP && contratoDoc === contratoP);
                });
                if (found) setDetectedPrestadorId(found.id);
              }
            }

            for (const doc of docs) {
              const usuariosArr: any[] = doc.usuarios || [];

              for (const usuario of usuariosArr) {
                const tipoDoc = String(usuario.tipoDocumentoIdentificacion || '');
                const numDoc  = String(usuario.numDocumentoIdentificacion  || '');
                const id = normalizeId(`${tipoDoc}-${numDoc}`) || normalizeId(numDoc);
                if (!id || id.length < 3) continue;

                const fnac = String(usuario.fechaNacimiento || '').split('T')[0];
                const sexo = (usuario.codSexo || '').toUpperCase();
                const prev = newUsuariosMap.get(id) || { id, sexo: '', fnac: '', nombre: '' };
                newUsuariosMap.set(id, { id, sexo: sexo || prev.sexo, fnac: fnac || prev.fnac, nombre: prev.nombre });

                const servicios = usuario.servicios || {};

                const addSrv = (cupsCode: string, fechaRaw: string) => {
                  const cups = cupsCode.trim().toUpperCase();
                  if (!cups) return;
                  if (!isKnown(cups)) return;
                  const tipo = getTipo(cups);
                  if (!tipo) return;
                  const fecha = String(fechaRaw || '').split(' ')[0].split('T')[0];
                  newRegistros.push({ cups, paciente: id, tipo, nombre: getNombre(cups), fecha });
                };

                for (const s of servicios.procedimientos  || []) addSrv(String(s.codProcedimiento  || ''), String(s.fechaInicioAtencion || ''));
                for (const s of servicios.consultas        || []) addSrv(String(s.codConsulta        || s.codProcedimiento || ''), String(s.fechaInicioAtencion || s.fechaConsulta || ''));
                for (const s of servicios.urgencias || []) {
                  const cupsUrg = String(s.codProcedimiento || s.codConsulta || '').trim().toUpperCase();
                  const fechaUrg = String(s.fechaInicioAtencion || '').split(' ')[0].split('T')[0];
                  const tipoUrg = cupsUrg ? (getTipo(cupsUrg) || 'URGENCIAS BC') : 'URGENCIAS BC';
                  const cupsGuard = cupsUrg || 'URGBC';
                  newRegistros.push({ cups: cupsGuard, paciente: id, tipo: tipoUrg, nombre: cupsUrg ? getNombre(cupsUrg) : 'Urgencias Baja Complejidad', fecha: fechaUrg });
                }
                for (const s of servicios.otrosServicios   || []) addSrv(String(s.codOtroServicio    || s.codProcedimiento || ''), String(s.fechaInicioAtencion || ''));
                for (const s of servicios.hospitalizacion  || []) {
                  const cupsHosp = String(s.codProcedimiento || '').trim().toUpperCase();
                  const fechaHosp = String(s.fechaInicioAtencion || s.fechaIngreso || '').split(' ')[0].split('T')[0];
                  const tipoHosp = cupsHosp ? (getTipo(cupsHosp) || 'HOSP BAJA COMPLEJIDAD') : 'HOSP BAJA COMPLEJIDAD';
                  const cupsGuardH = cupsHosp || 'HOSPBC';
                  newRegistros.push({ cups: cupsGuardH, paciente: id, tipo: tipoHosp, nombre: cupsHosp ? getNombre(cupsHosp) : 'Hospitalización Baja Complejidad', fecha: fechaHosp });
                }
                // Medicamentos: usar CantidadUnidadMedida real, excluir gases, dedup por paciente+código+fecha
                for (const s of servicios.medicamentos || []) {
                  const fecha = String(s.fechaDispensacion || s.fechaInicioAtencion || '').split('T')[0].split(' ')[0];
                  const nombre = String(s.nomGenerico || s.nombre || s.codMedicamento || 'Medicamento');
                  if (/OXIGENO|OXIGEN|GAS\s+MED|OXYGEN/i.test(nombre)) continue;
                  const codMed = String(s.codMedicamento || s.codProducto || 'MEDICAM').trim() || 'MEDICAM';
                  const cantidad = Math.max(1, parseInt(String(s.cantidadUnidadMedida || s.cantidad || s.numDosis || 1), 10) || 1);
                  const dupKey = `${id}|${codMed}|${fecha}`;
                  if (medDupSet.has(dupKey)) continue;
                  medDupSet.add(dupKey);
                  for (let q = 0; q < cantidad; q++) {
                    newRegistros.push({ cups: codMed, paciente: id, tipo: 'MEDICAMENTOS', nombre, fecha });
                  }
                }
              }
            }
          } catch {
            setMessage({ type: 'error', text: `Error leyendo JSON: ${file.name}` });
          }
        }
      }

      // Cargar TODOS los registros sin filtrar — el usuario revisa duplicados en el modal de acta
      // Solo MEDICAMENTOS ya tiene su propio dedup interno (medDupSet) por paciente+código+fecha
      setRegistros(prev => [...prev, ...newRegistros]);
      setUsuariosMap(newUsuariosMap);
      setOtrosLineas(prev => [...prev, ...newOtrosLineas]);
      const numFiles = (ripsFiles?.length || 0) + (jsonFiles?.length || 0);
      const medCount = newRegistros.filter(r => r.tipo === 'MEDICAMENTOS').length;
      const svcCount = newRegistros.filter(r => r.tipo !== 'MEDICAMENTOS').length;
      // Calcular cuántos tienen clave duplicada (para aviso informativo)
      const seenForMsg = new Set<string>();
      let dupCountMsg = 0;
      newRegistros.forEach(r => {
        if (r.tipo === 'MEDICAMENTOS') return;
        const k = `${r.paciente}|${r.cups}|${r.fecha}`;
        if (seenForMsg.has(k)) dupCountMsg++;
        else seenForMsg.add(k);
      });
      const dupMsg = dupCountMsg > 0
        ? ` · ⚠️ ${dupCountMsg} posibles duplicados — revísalos antes de generar el acta`
        : '';
      setMessage({ type: 'success', text: `Añadidos ${svcCount} servicios y ${medCount} medicamentos de ${numFiles} archivo(s)${dupMsg}.` });

    } catch (e) {
      console.error(e);
      setMessage({ type: 'error', text: 'Error en formato de archivos.' });
    } finally {
      setIsProcessing(false);
    }
  };

  // --- Calculations ---

  const { stats, chartData, rankingCUPS, rankingPacientes, duplicatesList, typeCount, isAuditMode } = useMemo(() => {
    // Filter active services
    const activeTypes = new Set(metas.filter(m => m.active).map(m => m.type));
    const filteredRegistros = registros.filter(r => activeTypes.has(r.tipo));

    // Stats
    const totalActivities = filteredRegistros.length;
    
    // Counts & Tracking
    const typeCount: Record<string, number> = {};
    const cupsCount: Record<string, {count: number, name: string, type: string}> = {};
    const cupsPacCount: Record<string, Record<string, number>> = {};
    const pacCount: Record<string, number> = {};
    const pacMeta: Record<string, { dates: string[], cups: string[] }> = {};
    const cupsPacDates: Record<string, Record<string, Set<string>>> = {};

    // Duplicates Tracking — todos los tipos excepto MEDICAMENTOS (cantidad genera copias legítimas)
    const TIPOS_SIN_DUPLICADOS = new Set(['MEDICAMENTOS']);
    const duplicateMap = new Map<string, { count: number, record: RipsRecord }>();

    filteredRegistros.forEach(r => {
      // 1. Detect Duplicates (excluir medicamentos, hospitalización y urgencias)
      if (!TIPOS_SIN_DUPLICADOS.has(r.tipo)) {
        const dupKey = `${r.paciente}|${r.cups}|${r.fecha}`;
        const currDup = duplicateMap.get(dupKey);
        if (currDup) {
          currDup.count++;
        } else {
          duplicateMap.set(dupKey, { count: 1, record: r });
        }
      }

      // 2. Type Aggregation
      typeCount[r.tipo] = (typeCount[r.tipo] || 0) + 1;

      // 3. CUPS Aggregation
      if (!cupsCount[r.cups]) cupsCount[r.cups] = { count: 0, name: r.nombre, type: r.tipo };
      cupsCount[r.cups].count++;

      // 4. CUPS Patient Aggregation
      if(!cupsPacCount[r.cups]) cupsPacCount[r.cups] = {};
      cupsPacCount[r.cups][r.paciente] = (cupsPacCount[r.cups][r.paciente] || 0) + 1;

      if(!cupsPacDates[r.cups]) cupsPacDates[r.cups] = {};
      if(!cupsPacDates[r.cups][r.paciente]) cupsPacDates[r.cups][r.paciente] = new Set();
      cupsPacDates[r.cups][r.paciente].add(r.fecha);

      // 5. Patient Aggregation
      pacCount[r.paciente] = (pacCount[r.paciente] || 0) + 1;
      
      if(!pacMeta[r.paciente]) pacMeta[r.paciente] = { dates: [], cups: [] };
      pacMeta[r.paciente].dates.push(r.fecha);
      pacMeta[r.paciente].cups.push(r.cups);
    });

    // Process Duplicates List
    const duplicatesList: DuplicateItem[] = [];
    duplicateMap.forEach((val, key) => {
      if (val.count > 1) {
        const u = usuariosMap.get(val.record.paciente);
        duplicatesList.push({
          id: key,
          paciente: val.record.paciente,
          nombre_paciente: u?.nombre || "NO REGISTRADO",
          cups: val.record.cups,
          nombre_cups: val.record.nombre,
          fecha: val.record.fecha,
          tipo: val.record.tipo,
          repeticiones: val.count
        });
      }
    });

    // Chart Data Preparation
    const detectedPrest = detectedPrestadorId ? prestadores.find(p => p.id === detectedPrestadorId) : null;
    const isPAI = detectedPrest?.tipoContrato === 'PAI';
    const isAuditMode = !detectedPrestadorId && registros.length > 0;

    let chartData: ChartDataPoint[];
    if (isAuditMode) {
      // Sin prestador seleccionado: mostrar todos los tipos encontrados en los RIPS (auditoría libre)
      chartData = Object.entries(typeCount)
        .filter(([, count]) => count > 0)
        .sort((a, b) => b[1] - a[1])
        .map(([tipo, count]) => ({
          name: tipo,
          meta: 0,
          ejecutado: count,
          cumplimiento: 0,
          color: '#6366f1'
        }));
    } else if (isPAI) {
      // PAI: collapse all vaccine types into a single "PAI" bar
      const totalEjecutado = TIPOS_PAI.reduce((sum, t) => sum + (typeCount[t] || 0), 0)
        + metas.filter(m => TIPOS_PAI.includes(m.type)).reduce((sum, m) => sum + (m.renuencias || 0), 0);
      const totalMeta = metas.filter(m => TIPOS_PAI.includes(m.type) && m.active)
        .reduce((sum, m) => sum + m.monthlyGoal * scale, 0);
      const pct = totalMeta > 0 ? Math.min(100, Math.round((totalEjecutado / totalMeta) * 100)) : 0;
      chartData = [{
        name: 'PAI',
        meta: totalMeta,
        ejecutado: totalEjecutado,
        cumplimiento: pct,
        color: '#10b981'
      }];
    } else {
      chartData = metas
        .filter(m => m.active)
        .map(m => {
          const ejecutadoRips = typeCount[m.type] || 0;
          const ejecutado = ejecutadoRips + (m.renuencias || 0);
          const totalMeta = m.monthlyGoal * scale;
          let pct = totalMeta > 0 ? Math.round((ejecutado / totalMeta) * 100) : 0;
          const capPct = pct > 100 ? 100 : pct;
          return {
            name: m.type,
            meta: totalMeta,
            ejecutado,
            cumplimiento: capPct,
            color: '#10b981'
          };
        });
    }

    // Ranking CUPS
    const rankingCUPS: RankingCupsItem[] = Object.entries(cupsCount)
      .map(([code, info]) => {
        const pacs = cupsPacCount[code] || {};
        const topPacEntry = Object.entries(pacs).sort((a,b) => b[1] - a[1])[0];
        const topPid = topPacEntry ? topPacEntry[0] : "";
        const topCnt = topPacEntry ? topPacEntry[1] : 0;
        
        const user = usuariosMap.get(topPid);
        const fn = user?.fnac || "";
        const datesSet = cupsPacDates[code]?.[topPid] || new Set();
        const datesStr = Array.from(datesSet).sort().join(", ");

        return {
          CUPS: code,
          Nombre: info.name,
          TipoSer: info.type,
          Cantidad: info.count,
          PacienteTop: topPid,
          PacienteTop_Cant: topCnt,
          PacienteTop_Nombre: user?.nombre || "",
          PacienteTop_Sexo: user?.sexo || "",
          PacienteTop_Edad: edadDetallada(fn),
          PacienteTop_GrupoEtario: grupoEtarioDesdeFN(fn),
          PacienteTop_Fechas: datesStr
        };
      })
      .sort((a, b) => b.Cantidad - a.Cantidad);

    // Ranking Pacientes
    const rankingPacientes: RankingPatientItem[] = Object.entries(pacCount)
      .map(([pid, count]) => {
        const user = usuariosMap.get(pid);
        const fn = user?.fnac || "";
        const pMeta = pacMeta[pid] || { cups: [], dates: [] };
        
        return {
          PacienteId: pid,
          Nombre: user?.nombre || "NO REGISTRADO",
          Sexo: user?.sexo || "-",
          Edad: edadDetallada(fn) || "-",
          GrupoEtario: grupoEtarioDesdeFN(fn) || "-",
          TotalAtenciones: count,
          ListaCUPS: pMeta.cups,
          ListaFechas: pMeta.dates
        };
      })
      .sort((a, b) => b.TotalAtenciones - a.TotalAtenciones);

    const topCup = rankingCUPS[0];
    const topPat = rankingPacientes[0];

    const stats: ProcessingStats = {
      totalActivities,
      totalPatients: usuariosMap.size,
      topCupsCode: topCup?.CUPS || "—",
      topCupsName: topCup?.Nombre || "",
      topCupsCount: topCup?.Cantidad || 0,
      topPatientId: topPat?.PacienteId || "—",
      topPatientName: topPat?.Nombre || "",
      topPatientCount: topPat?.TotalAtenciones || 0
    };

    return { stats, chartData, rankingCUPS, rankingPacientes, duplicatesList, typeCount, isAuditMode };

  }, [registros, metas, scale, usuariosMap, detectedPrestadorId, prestadores]);

  // Otros Servicios del mismo paciente y fecha que una urgencia (excluye traslados TAB)
  const urgVinculados = useMemo(() => {
    const urgKeys = new Set(registros.filter(r => r.tipo === 'URGENCIAS BC').map(r => `${r.paciente}|${r.fecha}`));
    return otrosLineas.filter(o => urgKeys.has(`${o.paciente}|${o.fecha}`) && !/^\d{3,4}T\d{2}$/.test(o.cups));
  }, [registros, otrosLineas]);

  // Prestador de un contrato de radicación respetando el régimen (RS/RC).
  // Cada régimen es un registro aparte con sus propias metas; el número de contrato del registro
  // puede no coincidir textualmente con el de radicación, así que se cae al NIT + régimen antes
  // de usar el registro del otro régimen.
  const matchPrestadorRad = (contrato: string, nit: any, reg: string) => {
    const regFull = reg === 'RC' ? 'CONTRIBUTIVO' : 'SUBSIDIADO';
    const mismoReg = (p: Prestador) => (p.regimen || 'SUBSIDIADO').toUpperCase() === regFull;
    const c0 = normContrato(contrato);
    const n0 = normNit(nit);
    const porContrato = prestadores.filter(p => normContrato(p.contrato) === c0);
    const porNit = n0 ? prestadores.filter(p => normNit(p.nit) === n0) : [];
    const candidatos = [...new Map([...porContrato, ...porNit].map(p => [p.id, p] as [string, Prestador])).values()];
    const masParecido = (lista: Prestador[]) => [...lista].sort((x, y) => simContrato(y.contrato, contrato) - simContrato(x.contrato, contrato))[0];
    const exacto = porContrato.find(mismoReg);
    if (exacto) return { p: exacto, modo: 'exacto' as const, candidatos };
    const nitReg = porNit.filter(mismoReg);
    if (nitReg.length) return { p: masParecido(nitReg), modo: 'nit' as const, candidatos };
    const otro = porContrato[0] || (porNit.length ? masParecido(porNit) : undefined);
    if (otro) return { p: otro, modo: 'otroRegimen' as const, candidatos };
    return { p: undefined, modo: 'ninguno' as const, candidatos };
  };
  const findPrestadorRad = (contrato: string, nit: any, reg: string): Prestador | undefined =>
    matchPrestadorRad(contrato, nit, reg).p;

  // Meses de ATENCIÓN que cubre un registro de radicación.
  // 1) Si trae fecha_min/fecha_max de las atenciones (bot de radicación: fechas de ARCHIVO-CONSULTAS)
  //    y son razonables (2026–2027, máximo 3 meses), se usan esos meses.
  // 2) Si no, se asume que periodo_mes es el mes de factura: atenciones del mes anterior.
  const mesesAtencionRegistro = (r: any): string[] => {
    const f = (x: any) => { const m = String(x || '').match(/^(\d{4})-(\d{2})/); return m ? [Number(m[1]), Number(m[2])] : null; };
    const ini = f(r.fecha_min), fin = f(r.fecha_max);
    if (ini && fin && ini[0] >= 2026 && fin[0] <= 2027) {
      const span = (fin[0] - ini[0]) * 12 + (fin[1] - ini[1]);
      if (span >= 0 && span <= 2) {
        const out: string[] = [];
        for (let k = 0; k <= span; k++) {
          const t = ini[0] * 12 + (ini[1] - 1) + k;
          out.push(mesClave(Math.floor(t / 12), (t % 12) + 1));
        }
        return out;
      }
    }
    if (!r.periodo_anio || !r.periodo_mes) return [];
    return [r.periodo_mes === 1 ? mesClave(r.periodo_anio - 1, 12) : mesClave(r.periodo_anio, r.periodo_mes - 1)];
  };

  // ── Radicación: un único criterio para "trimestre completo" y "trimestre ya evaluado" ──
  // Lo usan el panel Listos para evaluar, Estado Global y la alerta de pendientes.
  // La API guarda por mes de FACTURACIÓN: la atención del mes M llega en la factura de M+1.
  const radEstadoMes = (contrato: string, anio: number, mesAtencion: number, reg: string): 'ok' | 'sin_radicar' | 'en_cero' => {
    const objetivo = mesClave(anio, mesAtencion);
    const regs = (radData?.registros || []).filter((r: any) =>
      r.contrato === contrato && r.regimen === reg && mesesAtencionRegistro(r).includes(objetivo));
    if (regs.length === 0) return 'sin_radicar';
    // Con conteos: algún conteo > 0. Sin conteos: solo si trae recepción, radicación o fechas de atención.
    const conDatos = (r: any) => ['n_usuarios', 'n_servicios', 'meses_rips'].some(k => r[k] !== undefined)
      ? ((r.n_usuarios > 0) || (r.n_servicios > 0) || (r.meses_rips > 0))
      : !!(r.recepcion || r.radicacion || r.fecha_min);
    return regs.some(conDatos) ? 'ok' : 'en_cero';
  };
  const radTrimCompleto = (contrato: string, t: typeof RAD_TRIMS[0], reg: string) =>
    t.meses.every(m => radEstadoMes(contrato, t.anio, m, reg) === 'ok');
  // Un acta cuenta para un contrato por su número de contrato (normalizado o con los mismos números).
  // Por NIT solo si el acta no tiene contrato y el NIT tiene un único contrato en radicación:
  // un NIT con varios contratos (ej. SUMINFARMA Uribia y Riohacha) necesita un acta por contrato.
  const actaEsDeContrato = (a: Acta, contrato: string, nit: any) => {
    const aNit = normNit(a.nit) || normNit(prestadores.find(p => p.id === a.prestadorId)?.nit);
    if (normContrato(a.contrato)) {
      return normContrato(a.contrato) === normContrato(contrato) ||
        (!!aNit && aNit === normNit(nit) && simContrato(a.contrato, contrato) >= 3);
    }
    if (!aNit || aNit !== normNit(nit)) return false;
    return (radData?.contratos || []).filter((rc: any) => normNit(rc.nit) === aNit).length <= 1;
  };
  const radActaDeTrim = (contrato: string, nit: any, reg: string, t: typeof RAD_TRIMS[0]): Acta | undefined => {
    const regLabel = reg === 'RC' ? 'CONTRIBUTIVO' : 'SUBSIDIADO';
    const mesesT = t.meses.map(m => mesClave(t.anio, m));
    const lista = actas.filter(a =>
      (a.regimen || 'SUBSIDIADO').toUpperCase() === regLabel &&
      actaEsDeContrato(a, contrato, nit) &&
      mesesDePeriodo(a.periodoEvaluado).some(m => mesesT.includes(m)));
    return lista.find(a => !esActaHistorica(a)) || lista[0];
  };
  // Contrato de radicación registrado en la app (mismo número, o mismo NIT con los mismos números)
  const radContratoRegistrado = (c: any) =>
    prestadores.some(p => normContrato(p.contrato) === normContrato(c.contrato)) ||
    prestadores.some(p => normNit(p.nit) === normNit(c.nit) && simContrato(p.contrato, c.contrato) >= 3);

  // ── Validación: prestadores creados en la app frente a lo radicado (por mes de atención) ──
  const MESES_CICLO = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(m => ({ anio: 2026, mes: m })).concat([1, 2].map(m => ({ anio: 2027, mes: m })));
  const [showValidacion, setShowValidacion] = useState(false);
  const [valFiltro, setValFiltro] = useState('');
  const [valSoloProblemas, setValSoloProblemas] = useState(true);
  const validacion = useMemo(() => {
    if (!showValidacion || !radData) return null;
    const radCons: any[] = radData.contratos || [];
    const regsDe = (contrato: string, reg: string) =>
      (radData.registros || []).filter((r: any) => r.contrato === contrato && (r.regimen || 'RS') === reg);
    const filas = prestadores.map(p => {
      const regLabel = (p.regimen || 'SUBSIDIADO').toUpperCase();
      const reg = regLabel === 'CONTRIBUTIVO' ? 'RC' : 'RS';
      const exacto = radCons.find(c => normContrato(c.contrato) === normContrato(p.contrato));
      const parecido = exacto ? undefined : radCons.find(c => normNit(c.nit) === normNit(p.nit) && simContrato(c.contrato, p.contrato) >= 3);
      const rc = exacto || parecido;
      const delNit = radCons.filter(c => normNit(c.nit) === normNit(p.nit));
      const problemas: string[] = [];
      if (!rc) problemas.push(delNit.length
        ? `El contrato no está en radicación. Ese NIT tiene: ${delNit.map(c => c.contrato).join(', ')}`
        : 'Ni el contrato ni el NIT aparecen en radicación');
      else if (parecido) problemas.push(`En radicación el contrato está escrito ${rc.contrato}`);
      if (rc && regsDe(rc.contrato, reg).length === 0) problemas.push(`Radicación no tiene radicaciones ${regLabel.toLowerCase()} para este contrato`);
      const duplicado = prestadores.some(q => q.id !== p.id && normContrato(q.contrato) === normContrato(p.contrato) &&
        (q.regimen || 'SUBSIDIADO').toUpperCase() === regLabel);
      if (duplicado) problemas.push(`Hay otro registro con el mismo contrato y régimen en la app`);
      const meses = rc ? MESES_CICLO.map(({ anio, mes }) => radEstadoMes(rc.contrato, anio, mes, reg)) : [];
      const trims = rc ? RAD_TRIMS.map(t => ({ t, completo: radTrimCompleto(rc.contrato, t, reg), acta: radActaDeTrim(rc.contrato, rc.nit, reg, t) })) : [];
      return { p, regLabel, rc, problemas, meses, trims };
    });
    // Contratos radicados de NIT registrados que no tienen su registro (contrato + régimen) en la app
    const nitsApp = new Set(prestadores.map(p => normNit(p.nit)).filter(Boolean));
    const faltantes: { c: any; reg: string }[] = [];
    radCons.filter(c => nitsApp.has(normNit(c.nit))).forEach(c => {
      ['RS', 'RC'].forEach(reg => {
        const conDatos = MESES_CICLO.some(({ anio, mes }) => radEstadoMes(c.contrato, anio, mes, reg) === 'ok');
        if (!conDatos) return;
        const regLabel = reg === 'RC' ? 'CONTRIBUTIVO' : 'SUBSIDIADO';
        const existe = prestadores.some(p => (p.regimen || 'SUBSIDIADO').toUpperCase() === regLabel &&
          (normContrato(p.contrato) === normContrato(c.contrato) ||
           (normNit(p.nit) === normNit(c.nit) && simContrato(p.contrato, c.contrato) >= 3)));
        if (!existe) faltantes.push({ c, reg });
      });
    });
    const sinPrestador = radCons.filter(c => !nitsApp.has(normNit(c.nit)));
    return { filas, faltantes, sinPrestador };
  }, [showValidacion, radData, prestadores, actas]);

  // Número de contrato tal como se guarda: mayúsculas, guiones normales, sin espacios
  const limpiarContrato = (x: any) => String(x || '').toUpperCase().trim()
    .replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\s*-\s*/g, '-').replace(/\s+/g, '-')
    .replace(/-+/g, '-').replace(/^-|-$/g, '');
  type AvisoContrato = { tipo: 'error' | 'aviso' | 'info'; texto: string; sugerencias?: string[] };
  // Validación del N° de contrato al crear/editar un prestador: el mismo contrato debe quedar escrito
  // idéntico en ambos regímenes y igual que en radicación, o las metas se cruzan entre regímenes.
  const validarContratoPrestador = (form: Omit<Prestador, 'id'>, editId: string | null): AvisoContrato[] => {
    const out: AvisoContrato[] = [];
    const c = limpiarContrato(form.contrato);
    if (!c) return [{ tipo: 'error', texto: 'El N° de contrato es obligatorio.' }];
    const reg = (form.regimen || 'SUBSIDIADO').toUpperCase();
    const n0 = normNit(form.nit);
    const otros = prestadores.filter(p => p.id !== editId);
    const dup = otros.find(p => normContrato(p.contrato) === normContrato(c) && (p.regimen || 'SUBSIDIADO').toUpperCase() === reg);
    if (dup) out.push({ tipo: 'error', texto: `Ya existe el contrato ${dup.contrato} en régimen ${reg} (${dup.nombre}). Edite ese registro en lugar de crear otro.` });
    if (!/^[A-Z]{2,4}-\d{3,6}-\d{4}-\d{1,3}$/.test(c)) out.push({ tipo: 'aviso', texto: `"${c}" no tiene el formato habitual (ej. ASB-20001-2026-04).` });
    const sugeridos = new Set<string>();
    // Mismo NIT, número parecido pero escrito distinto (casi siempre el mismo contrato mal digitado)
    (n0 ? otros.filter(p => normNit(p.nit) === n0) : []).forEach(p => {
      const pc = limpiarContrato(p.contrato);
      if (!pc || normContrato(pc) === normContrato(c) || sugeridos.has(pc) || simContrato(pc, c) < 2) return;
      sugeridos.add(pc);
      out.push({ tipo: 'aviso', texto: `El registro ${(p.regimen || 'SUBSIDIADO').toUpperCase()} de este NIT tiene el contrato ${p.contrato}. Si es el mismo contrato, debe quedar idéntico.`, sugerencias: [pc] });
    });
    // Contra radicación (si ya se cargó)
    if (radData && n0) {
      const radCons = (radData.contratos || []).filter((rc: any) => normNit(rc.nit) === n0);
      if (radCons.length === 0) {
        out.push({ tipo: 'info', texto: `El NIT ${form.nit} no aparece en radicación; verifique el NIT.` });
      } else if (!radCons.some((rc: any) => normContrato(rc.contrato) === normContrato(c))) {
        const parecidos = radCons.filter((rc: any) => simContrato(rc.contrato, c) >= 2);
        const lista = (parecidos.length ? parecidos : radCons).map((rc: any) => limpiarContrato(rc.contrato)).filter((x: string) => !sugeridos.has(x));
        lista.forEach((x: string) => sugeridos.add(x));
        out.push({
          tipo: 'aviso',
          texto: parecidos.length
            ? `En radicación este NIT tiene el contrato ${parecidos.map((rc: any) => rc.contrato).join(', ')}.`
            : `"${c}" no existe en radicación para este NIT. Contratos radicados: ${radCons.map((rc: any) => rc.contrato).join(', ')}.`,
          sugerencias: lista.slice(0, 4),
        });
      }
    }
    return out;
  };

  // ── Cada contrato con sus dos regímenes (v2.33) ──
  const revisionRegimenes = useMemo(() => revisarRegimenes(prestadores, actas), [prestadores, actas]);
  // Meses de atención con datos por contrato y régimen de radicación (para la ventana de regímenes)
  const radIndiceMeses = useMemo(() => {
    const idx: Record<string, Set<string>> = {};
    (radData?.registros || []).forEach((r: any) => {
      const conDatos = ['n_usuarios', 'n_servicios', 'meses_rips'].some(k => r[k] !== undefined)
        ? ((r.n_usuarios > 0) || (r.n_servicios > 0) || (r.meses_rips > 0))
        : !!(r.recepcion || r.radicacion || r.fecha_min);
      if (!conDatos) return;
      const k = `${normContrato(r.contrato)}|${r.regimen || 'RS'}`;
      mesesAtencionRegistro(r).forEach(m => (idx[k] = idx[k] || new Set()).add(m));
    });
    return idx;
  }, [radData]);
  const [regFiltro, setRegFiltro] = useState('');
  const [regSel, setRegSel] = useState<Set<string> | null>(null); // null = todos los válidos marcados
  const [prestFormNota, setPrestFormNota] = useState<{ tipo: 'info' | 'aviso'; texto: string } | null>(null);
  useEffect(() => { if (!showPrestForm) setPrestFormNota(null); }, [showPrestForm]);
  useEffect(() => { if (showRegimenes) setRegSel(null); }, [showRegimenes]);
  // Fecha de creación aproximada desde el id (Date.now() al crear)
  const fechaDeId = (id: string) => { const n = Number(id); return n > 1.6e12 && n < 2.2e12 ? new Date(n).toLocaleDateString('es-CO') : '—'; };
  // Problemas de datos que impiden crear el régimen que falta sin revisar antes
  const problemaFaltante = (f: FaltanteRegimen): string | null => {
    if (!firmaContrato(f.contrato)) return 'Sin número de contrato: edite el registro';
    if (!/^\d{9,10}(-\d)?$/.test(String(f.nit || '').replace(/[\s.]/g, ''))) return `NIT "${f.nit}" mal digitado: edite el registro`;
    return null;
  };
  const camposFaltante = (f: FaltanteRegimen): Omit<Prestador, 'id'> => ({
    nombre: f.plantilla.nombre || f.nombre, nit: String(f.plantilla.nit || f.nit || '').trim().replace(/[\s.]/g, ''),
    departamento: f.plantilla.departamento || '', municipio: f.plantilla.municipio || '',
    contrato: limpiarContrato(f.contrato), vigencia: f.plantilla.vigencia || '', regimen: f.regimen,
    repLegalIPS: f.plantilla.repLegalIPS || '', tipoContrato: f.propuesta.tipoContrato, metas: f.propuesta.metas.map(m => ({ ...m })),
  });
  const notaFaltante = (f: FaltanteRegimen): { tipo: 'info' | 'aviso'; texto: string } => f.propuesta.fuente
    ? { tipo: f.propuesta.aviso ? 'aviso' : 'info', texto: `Metas del ${f.regimen.toLowerCase()} recuperadas del ${f.propuesta.fuente}. ${f.propuesta.aviso || 'Revíselas antes de guardar.'}` }
    : { tipo: 'aviso', texto: `${f.propuesta.aviso ? f.propuesta.aviso + ' ' : ''}El ${f.regimen.toLowerCase()} no tiene actas de donde recuperar metas: digítelas (no se copian del otro régimen).` };
  // Abre el formulario precargado para crear el régimen que le falta a un contrato
  const abrirCrearRegimen = (f: FaltanteRegimen) => {
    setPrestForm(camposFaltante(f));
    setEditPrest(null);
    setPrestFormNota(notaFaltante(f));
    setShowPrestForm(true);
  };
  const abrirEditarPrestador = (p: Prestador) => {
    setEditPrest(p);
    const saved = new Map((p.metas || []).map((m: ServiceTypeMeta) => [m.type, m]));
    const merged = metas.map(m => saved.get(m.type) ?? { ...m, monthlyGoal: 0 });
    (p.metas || []).filter(m => !merged.some(x => x.type === m.type)).forEach(m => merged.push(m));
    setPrestForm({ nombre: p.nombre, nit: p.nit, departamento: p.departamento, municipio: p.municipio, contrato: p.contrato, vigencia: p.vigencia || '', regimen: p.regimen || 'SUBSIDIADO', repLegalIPS: p.repLegalIPS || '', metas: merged, tipoContrato: p.tipoContrato });
    setShowPrestForm(true);
  };
  // Crea de una vez los registros que faltan (metas desde sus actas, o en 0 para digitarlas)
  const crearRegimenesFaltantes = (lista: FaltanteRegimen[]) => {
    if (!lista.length) return;
    const conMetas = lista.filter(f => f.propuesta.fuente).length;
    if (!window.confirm(
      `Se crearán ${lista.length} registro(s) de prestador:\n\n` +
      `• ${conMetas} con las metas recuperadas de sus propias actas\n` +
      `• ${lista.length - conMetas} con las metas en 0 (digítelas antes de evaluar)\n\n` +
      `No se copian metas del otro régimen. ¿Continuar?`)) return;
    const t0 = Date.now();
    setPrestadores(prev => {
      const existentes = new Set(prev.map(p => revisionRegimenes.claveDe(p.nit, p.contrato, regimenDe(p))));
      return [...prev, ...lista.filter(f => !existentes.has(f.clave)).map((f, i) => ({ ...camposFaltante(f), id: String(t0 + i) }))];
    });
    setRegSel(null);
    setMessage({ type: 'success', text: `Se crearon ${lista.length} registros. Los que quedaron con metas en 0 aparecen como "sin metas": edítelos antes de evaluar.` });
  };
  // Deja el mismo número de contrato en todos los registros de un contrato escrito distinto
  const unificarContrato = (registros: Prestador[], texto: string) => {
    const t = limpiarContrato(texto);
    if (!window.confirm(`Se escribirá el contrato como ${t} en ${registros.length} registro(s):\n\n${registros.map(p => `• ${p.contrato} · ${regimenDe(p)}`).join('\n')}\n\n¿Continuar?`)) return;
    const ids = new Set(registros.map(p => p.id));
    setPrestadores(prev => prev.map(p => ids.has(p.id) ? { ...p, contrato: t } : p));
    setMessage({ type: 'success', text: `Contrato unificado como ${t}.` });
  };

  // Auto-consolidate PAI actas when opened or when RIPS change
  useEffect(() => {
    if (!inlineActa) return;
    const isPAIActa = inlineActa.servicios.some(s => TIPOS_PAI.includes(s.tipo));
    const alreadySinglePAI = inlineActa.servicios.length === 1 && inlineActa.servicios[0].tipo === 'PAI';
    if (!isPAIActa && !alreadySinglePAI) return;

    const p = prestadores.find(x => x.id === inlineActa.prestadorId) || prestadores.find(x => x.nit === inlineActa.nit);
    const ripsMatch = p?.id === detectedPrestadorId;
    const paiChartEntry = chartData.find(c => c.name === 'PAI');
    const paiServs = inlineActa.servicios.filter(s => TIPOS_PAI.includes(s.tipo) || s.tipo === 'PAI');
    const totalProg = paiServs.reduce((sum, s) => sum + s.programado, 0);
    const storedEjec = paiServs.reduce((sum, s) => sum + s.ejecutado, 0);
    const liveEjec = ripsMatch && paiChartEntry ? paiChartEntry.ejecutado : storedEjec;
    const needsUpdate = isPAIActa || (alreadySinglePAI && ripsMatch && paiChartEntry && inlineActa.servicios[0].ejecutado !== liveEjec);
    if (!needsUpdate) return;

    setInlineActa(prev => prev ? { ...prev, servicios: [{ tipo: 'PAI', programado: totalProg, ejecutado: liveEjec }] } : prev);
  }, [inlineActa?.id, chartData, detectedPrestadorId]); // eslint-disable-line react-hooks/exhaustive-deps

  // --- Search Logic for Raw Rips ---
  const filteredRawRips = useMemo(() => {
    if (!searchTerm) return registros;
    const lower = searchTerm.toLowerCase();
    return registros.filter(r => 
      r.cups.toLowerCase().includes(lower) || 
      r.nombre.toLowerCase().includes(lower) || 
      r.tipo.toLowerCase().includes(lower) ||
      r.paciente.toLowerCase().includes(lower)
    );
  }, [registros, searchTerm]);

  // --- Pagination Logic ---
  const totalPagesPat = Math.ceil(rankingPacientes.length / ITEMS_PER_PAGE);
  const currentPatData = rankingPacientes.slice((pagePat - 1) * ITEMS_PER_PAGE, pagePat * ITEMS_PER_PAGE);

  const totalPagesCup = Math.ceil(rankingCUPS.length / ITEMS_PER_PAGE);
  const currentCupData = rankingCUPS.slice((pageCup - 1) * ITEMS_PER_PAGE, pageCup * ITEMS_PER_PAGE);

  const totalPagesRips = Math.ceil(filteredRawRips.length / ITEMS_PER_PAGE);
  const currentRipsData = filteredRawRips.slice((pageRips - 1) * ITEMS_PER_PAGE, pageRips * ITEMS_PER_PAGE);

  // --- Helper for Charts ---
  const formatXAxis = (tickItem: string) => tickItem || '';
  
  // Theme helpers for charts
  const chartColors = theme === 'dark' 
    ? { text: '#94a3b8', grid: '#1e293b', tooltipBg: '#0f172a', tooltipBorder: '#334155', tooltipText: '#f1f5f9' }
    : { text: '#64748b', grid: '#e2e8f0', tooltipBg: '#ffffff', tooltipBorder: '#cbd5e1', tooltipText: '#1e293b' };


  // --- Exports ---
  const handleExportGlobal = () => {
    try {
      const wb = utils.book_new();

      // Hoja 1: Metas vs Ejecutado
      utils.book_append_sheet(wb, utils.json_to_sheet(chartData), "Metas_vs_Ejecutado");

      // Hoja 2: Ranking CUPS
      utils.book_append_sheet(wb, utils.json_to_sheet(rankingCUPS), "Ranking_CUPS");

      // Hoja 3: Ranking Pacientes — deduplicar CUPS y fechas para evitar crash por celdas gigantes
      const exportPat = rankingPacientes.map(p => {
        const cupsUnicos = [...new Set(p.ListaCUPS)].join(", ");
        const fechaMin = p.ListaFechas.filter(Boolean).sort()[0] || "";
        const fechaMax = p.ListaFechas.filter(Boolean).sort().slice(-1)[0] || "";
        return {
          PacienteId:      p.PacienteId,
          Nombre:          p.Nombre,
          Sexo:            p.Sexo,
          Edad:            p.Edad,
          GrupoEtario:     p.GrupoEtario,
          TotalAtenciones: p.TotalAtenciones,
          CUPS_Utilizados: cupsUnicos.slice(0, 500),   // límite seguro Excel
          FechaPrimera:    fechaMin,
          FechaUltima:     fechaMax,
        };
      });
      utils.book_append_sheet(wb, utils.json_to_sheet(exportPat), "Ranking_Pacientes");

      writeFile(wb, "Reporte_Global_Auditoria.xlsx");
    } catch (err) {
      console.error("Export Global error:", err);
      setMessage({ type: 'error', text: `Error al exportar: ${(err as Error).message || err}` });
    }
  };

  const handleExportRankingPacientes = () => {
    const wb = utils.book_new();
    const exportPat = rankingPacientes.map(p => ({
        ...p,
        ListaCUPS: p.ListaCUPS.join("\n"), 
        ListaFechas: p.ListaFechas.join("\n")
    }));
    utils.book_append_sheet(wb, utils.json_to_sheet(exportPat), "Ranking_Pacientes");
    writeFile(wb, "Ranking_Pacientes.xlsx");
  };

  const handleExportRankingCUPS = () => {
    const wb = utils.book_new();
    utils.book_append_sheet(wb, utils.json_to_sheet(rankingCUPS), "Ranking_CUPS");
    writeFile(wb, "Ranking_CUPS.xlsx");
  };

  const handleExportDuplicates = () => {
    const wb = utils.book_new();
    utils.book_append_sheet(wb, utils.json_to_sheet(duplicatesList), "Duplicados");
    writeFile(wb, "Auditoria_Duplicados.xlsx");
  };

  const handleExportRipsOrganizados = () => {
    const wb = utils.book_new();

    const usuariosData = Array.from(usuariosMap.values()).map((u: UserRecord) => ({
      Numero_Identificacion: u.id,
      Nombre_Completo: u.nombre,
      Sexo: u.sexo,
      Fecha_Nacimiento: u.fnac,
      Edad: edadDetallada(u.fnac),
      Grupo_Etario: grupoEtarioDesdeFN(u.fnac)
    }));
    utils.book_append_sheet(wb, utils.json_to_sheet(usuariosData), "USUARIOS");

    const consultas: any[] = [];
    const procedimientos: any[] = [];
    const otros: any[] = [];

    registros.forEach(r => {
      const row = {
        Numero_Identificacion: r.paciente,
        Fecha_Servicio: r.fecha,
        Codigo_CUPS: r.cups,
        Nombre_Procedimiento: r.nombre,
        Tipo_Servicio_Maestro: r.tipo
      };

      const t = r.tipo.toUpperCase();
      if (t.includes("CONSULTA") || t.includes("MEDICINA GENERAL") || t.includes("ESPECIALIZADA") || t.includes("URGENCIA")) {
        consultas.push(row);
      } else if (t.includes("LABORATORIO") || t.includes("IMAGEN") || t.includes("ODONTOLOGIA") || t.includes("PROCEDIMIENTO") || t.includes("QUIRURGICO") || t.includes("APOYO")) {
        procedimientos.push(row);
      } else {
        otros.push(row);
      }
    });

    if(consultas.length > 0) utils.book_append_sheet(wb, utils.json_to_sheet(consultas), "CONSULTAS");
    if(procedimientos.length > 0) utils.book_append_sheet(wb, utils.json_to_sheet(procedimientos), "PROCEDIMIENTOS");
    if(otros.length > 0) utils.book_append_sheet(wb, utils.json_to_sheet(otros), "OTROS_SERVICIOS");

    writeFile(wb, "RIPS_Consolidado_Organizado.xlsx");
  };

  if (!currentUser) return (
    <LoginScreen
      users={users}
      onLogin={u => { setCurrentUser(u); sessionStorage.setItem('currentUser', JSON.stringify(u)); }}
      theme={theme}
    />
  );

  const isAdmin = currentUser.role === 'admin';
  const isSuperAdmin = isAdmin && currentUser.username === 'admin';
  const hasPerm = (key: string) => isAdmin || (currentUser.permissions ?? []).includes(key);

  return (
    <div className="min-h-screen pb-20 font-sans transition-colors duration-300">
      {/* Header Glassmorphism */}
      <header className="sticky top-0 z-50 glass-panel shadow-lg dark:shadow-2xl">
        <div className="w-full max-w-[1800px] mx-auto px-4 sm:px-6 lg:px-8 py-4 flex flex-col md:flex-row items-center justify-between gap-4">
          <div className="flex flex-col">
            <h1 className="text-2xl font-bold bg-gradient-to-r from-blue-600 via-indigo-600 to-purple-600 dark:from-blue-400 dark:via-indigo-400 dark:to-purple-400 bg-clip-text text-transparent flex items-center gap-2">
              <Activity className="h-6 w-6 text-indigo-600 dark:text-indigo-400" />
              Evaluación Cápita Asistencia
            </h1>
            <div className="flex items-center gap-2 mt-0.5">
              <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">Análisis inteligente de prestación de servicios</p>
              {registros.length > 0 && (
                <span className="text-[10px] font-bold bg-indigo-100 dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300 px-2 py-0.5 rounded-full border border-indigo-200 dark:border-indigo-500/30">
                  {registros.length.toLocaleString()} registros
                </span>
              )}
              {periodoTexto && (
                <span className="text-[10px] font-bold bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 px-2 py-0.5 rounded-full border border-emerald-200 dark:border-emerald-500/30 flex items-center gap-1">
                  <Calendar className="h-3 w-3" /> {periodoTexto}
                </span>
              )}
            </div>
          </div>
          
          <div className="flex items-center gap-3 w-full md:w-auto">
            <button
              onClick={toggleTheme}
              className="p-2 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 transition-all border border-slate-200 dark:border-slate-700 shadow-sm"
              title={theme === 'dark' ? "Cambiar a modo claro" : "Cambiar a modo oscuro"}
            >
              {theme === 'dark' ? <Sun className="h-5 w-5 text-amber-400" /> : <Moon className="h-5 w-5 text-indigo-500" />}
            </button>
            <div className="hidden md:flex items-center gap-2 px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
              <User className="h-4 w-4 text-slate-500 dark:text-slate-400 flex-shrink-0" />
              <span className="text-sm font-medium text-slate-700 dark:text-slate-300 max-w-[120px] truncate">{currentUser.nombre}</span>
              <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full flex-shrink-0 ${isAdmin ? 'bg-indigo-100 dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300' : 'bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-400'}`}>
                {isAdmin ? 'Admin' : 'General'}
              </span>
            </div>
            <button
              onClick={() => { setChangePwForm({ current: '', next: '', confirm: '' }); setChangePwError(''); setShowChangePwFields({ current: false, next: false, confirm: false }); setShowChangePw(true); }}
              className="p-2 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-indigo-50 dark:hover:bg-indigo-500/10 hover:text-indigo-600 dark:hover:text-indigo-400 transition-all border border-slate-200 dark:border-slate-700 shadow-sm"
              title="Cambiar contraseña"
            >
              <Lock className="h-5 w-5" />
            </button>
            <button
              onClick={handleLogout}
              className="p-2 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-red-50 dark:hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400 transition-all border border-slate-200 dark:border-slate-700 shadow-sm"
              title="Cerrar sesión"
            >
              <LogOut className="h-5 w-5" />
            </button>
            <div className="h-6 w-px bg-slate-300 dark:bg-slate-700 mx-1 hidden md:block"></div>
            {currentUser?.role === 'admin' && localStorage.getItem('actas_backup') && (
              <button
                onClick={handleRestoreBackup}
                className="hidden md:flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-400 hover:bg-amber-100 dark:hover:bg-amber-500/20 border border-amber-200 dark:border-amber-500/30 transition-all"
                title="Restaurar actas desde respaldo local (solo administrador)"
              >
                <HardDrive className="h-4 w-4" /> Restaurar
              </button>
            )}
            {currentUser?.role === 'admin' && localStorage.getItem('actas_backup') && (
              <button
                onClick={() => setShowLimpieza(true)}
                className="hidden md:flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 transition-all"
                title="Ver qué actas quitó la limpieza automática de repetidas"
              >
                <ClipboardList className="h-4 w-4" /> Ver limpieza
              </button>
            )}
            <div className="flex items-center gap-2">
              {supabaseStatus !== 'unknown' && (
                <span
                  title={supabaseStatus === 'ok' ? 'Supabase conectado' : supabaseStatus === 'error' ? 'Supabase no disponible — la sincronización puede fallar' : 'Verificando Supabase...'}
                  className="flex items-center gap-1 text-xs font-medium px-2 py-1 rounded-full border"
                  style={{
                    background: supabaseStatus === 'ok' ? 'rgba(34,197,94,0.1)' : supabaseStatus === 'error' ? 'rgba(239,68,68,0.1)' : 'rgba(234,179,8,0.1)',
                    borderColor: supabaseStatus === 'ok' ? 'rgba(34,197,94,0.4)' : supabaseStatus === 'error' ? 'rgba(239,68,68,0.4)' : 'rgba(234,179,8,0.4)',
                    color: supabaseStatus === 'ok' ? '#16a34a' : supabaseStatus === 'error' ? '#dc2626' : '#ca8a04',
                  }}
                >
                  <span className={`w-2 h-2 rounded-full ${supabaseStatus === 'checking' ? 'animate-pulse' : ''}`} style={{ background: supabaseStatus === 'ok' ? '#22c55e' : supabaseStatus === 'error' ? '#ef4444' : '#eab308' }} />
                  <span className="hidden sm:inline">{supabaseStatus === 'ok' ? '🖥️ Servidor · BD activa' : supabaseStatus === 'error' ? '🖥️ Servidor · BD error' : '🖥️ Servidor · BD...'}</span>
                </span>
              )}
              <button
                onClick={handleSaveSession}
                disabled={isSaving}
                className={`flex-1 md:flex-none flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-all shadow-md ${isSaving ? 'bg-slate-100 dark:bg-slate-800 text-slate-400 cursor-wait' : 'bg-gradient-to-r from-blue-600 to-indigo-600 text-white hover:from-blue-700 hover:to-indigo-700 active:scale-95'}`}
              >
                {isSaving ? <div className="w-4 h-4 rounded-full border-2 border-current border-t-transparent animate-spin"/> : <Server className="h-4 w-4" />}
                <span>{isSaving ? 'Sincronizando...' : 'Sincronizar'}</span>
              </button>
            </div>
          </div>
        </div>
        {/* Tab Navigation */}
        <div className="w-full max-w-[1800px] mx-auto px-4 sm:px-6 lg:px-8 flex border-t border-slate-200/60 dark:border-slate-800/60">
          <button
            onClick={() => setActiveTab('dashboard')}
            className={`flex items-center gap-2 px-5 py-2.5 text-sm font-medium border-b-2 transition-all ${activeTab === 'dashboard' ? 'border-indigo-600 text-indigo-600 dark:border-indigo-400 dark:text-indigo-400' : 'border-transparent text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'}`}
          >
            <BarChart3 className="h-4 w-4" /> Dashboard
          </button>
          {(hasPerm('mantenimiento') || hasPerm('usuarios') || hasPerm('prestadores')) && (
          <button
            onClick={() => setActiveTab('mantenimiento')}
            className={`flex items-center gap-2 px-5 py-2.5 text-sm font-medium border-b-2 transition-all ${activeTab === 'mantenimiento' ? 'border-indigo-600 text-indigo-600 dark:border-indigo-400 dark:text-indigo-400' : 'border-transparent text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'}`}
          >
            <Settings className="h-4 w-4" /> Mantenimiento
          </button>
          )}
          {hasPerm('actas') && (
          <button
            onClick={() => setActiveTab('actas')}
            className={`flex items-center gap-2 px-5 py-2.5 text-sm font-medium border-b-2 transition-all ${activeTab === 'actas' ? 'border-indigo-600 text-indigo-600 dark:border-indigo-400 dark:text-indigo-400' : 'border-transparent text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'}`}
          >
            <ClipboardList className="h-4 w-4" /> Actas
            {actas.length > 0 && (
              <span className="bg-indigo-100 dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300 text-[10px] font-bold px-1.5 py-0.5 rounded-full">{actas.length}</span>
            )}
          </button>
          )}
          {hasPerm('reportes') && (
          <button
            onClick={() => setActiveTab('reportes')}
            className={`flex items-center gap-2 px-5 py-2.5 text-sm font-medium border-b-2 transition-all ${activeTab === 'reportes' ? 'border-indigo-600 text-indigo-600 dark:border-indigo-400 dark:text-indigo-400' : 'border-transparent text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'}`}
          >
            <FileText className="h-4 w-4" /> Reportes
          </button>
          )}
          {hasPerm('renuncias') && (
          <button
            onClick={() => setActiveTab('renuncias')}
            className={`flex items-center gap-2 px-5 py-2.5 text-sm font-medium border-b-2 transition-all ${activeTab === 'renuncias' ? 'border-rose-600 text-rose-600 dark:border-rose-400 dark:text-rose-400' : 'border-transparent text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'}`}
          >
            <ClipboardList className="h-4 w-4" /> Renuncias
          </button>
          )}
        </div>
      </header>

      <main className="w-full max-w-[1800px] mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
        
        {/* Messages */}
        {message && (
          <div className={`p-4 rounded-xl flex items-center gap-3 animate-in fade-in slide-in-from-top-4 duration-300 shadow-md ${
            message.type === 'error' ? 'bg-red-50 dark:bg-red-500/10 text-red-800 dark:text-red-200 border border-red-200 dark:border-red-500/20' : 
            message.type === 'success' ? 'bg-emerald-50 dark:bg-emerald-500/10 text-emerald-800 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-500/20' :
            'bg-blue-50 dark:bg-blue-500/10 text-blue-800 dark:text-blue-200 border border-blue-200 dark:border-blue-500/20'
          }`}>
            {message.type === 'error' ? <AlertTriangle className="h-5 w-5 flex-shrink-0" /> : <CheckCircle className="h-5 w-5 flex-shrink-0" />}
            <span className="text-sm font-medium flex-1">{message.text}</span>
            <button onClick={() => setMessage(null)} className="p-1 rounded-md hover:bg-black/10 dark:hover:bg-white/10 transition-colors flex-shrink-0 ml-2">
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {activeTab === 'dashboard' && (() => {
          const prestadoresAsistencial = prestadores;

          const dashQ = searchPrestador.toLowerCase();
          const dashFiltrados = prestadoresAsistencial.filter(p =>
            !dashQ || p.nombre.toLowerCase().includes(dashQ) ||
            p.contrato.toLowerCase().includes(dashQ) ||
            (p.nit || '').includes(dashQ)
          );
          const dashGruposObj: Record<string, typeof prestadoresAsistencial> = {};
          dashFiltrados.forEach(p => {
            const key = p.nit || p.nombre;
            if (!dashGruposObj[key]) dashGruposObj[key] = [];
            dashGruposObj[key].push(p);
          });
          const dashGrupos = Object.entries(dashGruposObj);

          return (<>

        {/* --- Prestador Detectado Banner --- */}
        {(() => {
          const dp = detectedPrestadorId ? prestadores.find(p => p.id === detectedPrestadorId) : null;
          if (!dp) return null;
          return (
            <div className="glass-panel rounded-2xl px-5 py-3 flex flex-wrap items-center justify-between gap-3 border-l-4 border-indigo-500 shadow-lg animate-in fade-in slide-in-from-top-2 duration-300">
              <div className="flex items-center gap-3 flex-wrap">
                <div className="p-2 bg-indigo-100 dark:bg-indigo-500/20 rounded-lg">
                  <Building2 className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                </div>
                <div>
                  <p className="text-[10px] font-semibold text-indigo-500 dark:text-indigo-400 uppercase tracking-wider">Prestador detectado en RIPS</p>
                  <p className="text-sm font-bold text-slate-800 dark:text-white leading-tight">{dp.nombre}</p>
                </div>
                <div className="flex flex-wrap gap-3 text-xs text-slate-500 dark:text-slate-400 ml-1">
                  {dp.nit && <span className="bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded font-mono">NIT: {dp.nit}</span>}
                  {dp.contrato && <span className="bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded">📋 {dp.contrato}</span>}
                  {dp.municipio && <span className="bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded">📍 {[dp.departamento, dp.municipio].filter(Boolean).join(', ')}</span>}
                </div>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => handleLoadPrestadorMetas(dp)}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-medium transition-all shadow-sm"
                >
                  <TrendingUp className="h-3.5 w-3.5" /> Cargar Metas
                </button>
                <button
                  onClick={() => { handleGenerarActa(dp); }}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-medium transition-all shadow-sm"
                >
                  <ClipboardList className="h-3.5 w-3.5" /> Generar Acta
                </button>
                <button
                  onClick={() => setDetectedPrestadorId(null)}
                  className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
          );
        })()}

        {/* --- Listos para evaluar (Radicación) --- */}
        {isAdmin && (() => {
          const RAD_TOKEN = 'DUSAKAWI-RIPS-2026';
          const RAD_BASE  = 'https://radicacion.vercel.app';
          const MESES_N   = ['ENE','FEB','MAR','ABR','MAY','JUN','JUL','AGO','SEP','OCT','NOV','DIC'];
          const TRIMS = RAD_TRIMS;
          const mkKey = (anio: number, mes: number) => `${anio}-${mes}`;

          // Reglas compartidas (ver radEstadoMes / radActaDeTrim): mes de atención M = factura de M+1;
          // un mes cuenta si su factura tiene usuarios, servicios o meses RIPS.
          const tieneReg = (contrato: string, anio: number, mesAtencion: number, reg: string) =>
            radEstadoMes(contrato, anio, mesAtencion, reg) === 'ok';

          const trimCompleto = (contrato: string, t: typeof TRIMS[0], reg: string) => radTrimCompleto(contrato, t, reg);

          const trimActa = (contrato: string, reg: string, t: typeof TRIMS[0]) => {
            const nit = (radData?.contratos || []).find((rc: any) => rc.contrato === contrato)?.nit;
            return !!radActaDeTrim(contrato, nit, reg, t);
          };

          const mesesDispArray = (contrato: string, reg: string) => {
            const out: { anio: number; mes: number }[] = [];
            for (let m = 3; m <= 12; m++) if (tieneReg(contrato, 2026, m, reg)) out.push({ anio: 2026, mes: m });
            for (let m = 1; m <= 2; m++) if (tieneReg(contrato, 2027, m, reg)) out.push({ anio: 2027, mes: m });
            return out;
          };

          // Un régimen está "pendiente" si tiene al menos un trimestre completo sin acta
          const regPendiente = (contrato: string, reg: string) =>
            TRIMS.some(t => trimCompleto(contrato, t, reg) && !trimActa(contrato, reg, t));

          interface RCon { contrato: string; prestador: string; nit: string }
          const radContratos: RCon[] = radData?.contratos || [];
          const todosContratos = radContratos
            // Solo contratos registrados en la app (mismo número, o mismo NIT con los mismos números)
            .filter(c => radContratoRegistrado(c))
            .map(c => {
              const todosRegs = [...new Set(
                (radData?.registros || [])
                  .filter((r: any) => r.contrato === c.contrato &&
                    ((r.periodo_anio === 2026 && r.periodo_mes >= 3) || (r.periodo_anio === 2027 && r.periodo_mes <= 2)))
                  .map((r: any) => r.regimen || 'RS')
              )] as string[];
              // Solo mostrar regímenes que aún tienen algo pendiente de evaluar
              const regs = todosRegs.filter(reg => regPendiente(c.contrato, reg));
              return { ...c, regs };
            // Solo contratos que tienen al menos un régimen pendiente
            }).filter(c => c.regs.length > 0);

          const gruposObj: Record<string, { prestador: string; nit: string; contratos: typeof todosContratos }> = {};
          todosContratos.forEach(c => {
            const k = c.nit || c.prestador;
            if (!gruposObj[k]) gruposObj[k] = { prestador: c.prestador, nit: c.nit, contratos: [] };
            gruposObj[k].contratos.push(c);
          });
          // Solo grupos con al menos un contrato pendiente
          const grupos = Object.values(gruposObj).filter(g => g.contratos.length > 0);

          const pendienteTotal = grupos.reduce((acc, g) =>
            acc + g.contratos.reduce((a2, c) => a2 + c.regs.length, 0), 0);

          // Descarga un mes con 1 reintento automático en error 5xx
          const fetchRipsMes = async (contrato: string, anio: number, mes: number, reg: string): Promise<{ txt: string } | { error: string }> => {
            const url = `${RAD_BASE}/api/rips-ext?contrato=${encodeURIComponent(contrato)}&anio=${anio}&mes=${mes}&regimen=${reg}&formato=txt`;
            const doFetch = () => fetch(url, { headers: { 'x-token': RAD_TOKEN } });
            let resp = await doFetch();
            if (resp.status >= 500) {
              await new Promise(r => setTimeout(r, 2500));
              resp = await doFetch();
            }
            if (!resp.ok) return { error: `HTTP ${resp.status}` };
            const txt = await resp.text();
            return { txt };
          };

          const doDownload = async () => {
            if (!radSelector) return;
            const { c, reg, selMeses, pFound: pElegido } = radSelector;
            if (selMeses.size === 0) { setMessage({ type: 'error', text: 'Selecciona al menos un mes.' }); return; }
            const key = `${c.contrato}|${reg}|sel`;
            setRadEvaluando(key);
            const archivos: File[] = [];
            const mesesLabels: string[] = [];
            const mesesESLabels: string[] = [];
            const mesesOmitidos: string[] = [];
            const mesesOrdenados = [...selMeses].map(k2 => {
              const [a, m] = k2.split('-').map(Number);
              return { anio: a, mes: m };
            }).sort((a, b) => a.anio - b.anio || a.mes - b.mes);
            const MESES_FULL = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
            for (const { anio, mes } of mesesOrdenados) {
              try {
                const result = await fetchRipsMes(c.contrato, anio, mes, reg);
                if ('error' in result) {
                  mesesOmitidos.push(`${MESES_FULL[mes-1]} (${result.error})`);
                  continue;
                }
                const { txt } = result;
                const hasRips = /ARCHIVO-USUARIOS|ARCHIVO-CONSULTAS|ARCHIVO-PROCEDIMIENTOS|ARCHIVO-URGENCIAS|ARCHIVO-MEDICAMENTOS/i.test(txt);
                if (!txt || !hasRips) {
                  mesesOmitidos.push(`${MESES_FULL[mes-1]} (sin datos RIPS)`);
                  continue;
                }
                archivos.push(new File([txt], `RIPS_${c.contrato}_${MESES_N[mes-1]}${anio}.txt`, { type: 'text/plain' }));
                mesesLabels.push(MESES_N[mes - 1]);
                mesesESLabels.push(`${MESES_FULL[mes - 1]} ${anio}`);
              } catch (e: any) {
                mesesOmitidos.push(`${MESES_FULL[mes-1]} (${e.message})`);
              }
            }
            setRadEvaluando(null);
            if (archivos.length === 0) {
              setMessage({ type: 'error', text: `No se descargaron RIPS.${mesesOmitidos.length ? ' Omitidos: ' + mesesOmitidos.join(', ') : ''}` });
              return;
            }
            if (mesesOmitidos.length > 0) {
              setMessage({ type: 'info', text: `⚠️ Meses omitidos (sin datos o error): ${mesesOmitidos.join(', ')}. Se continúa con ${archivos.length} mes(es).` });
            }
            // NIT como string para comparar correctamente
            const pFound = pElegido ?? findPrestadorRad(c.contrato, c.nit, reg);
            // Período en español para pre-llenar el acta
            const periodoStr = mesesESLabels.join(', ');
            setRadSelector(null);
            setRadFilesReady({ contrato: c.contrato, reg, prestador: c.prestador, files: archivos, meses: mesesLabels, pFound, periodoStr });
          };

          if (!radData && !radFetching && !radError) return null;

          // Filtrar por búsqueda
          const q = radSearch.trim().toLowerCase();
          const gruposFiltrados = q
            ? grupos.filter(g =>
                g.prestador.toLowerCase().includes(q) ||
                g.nit.toLowerCase().includes(q) ||
                g.contratos.some(c => c.contrato.toLowerCase().includes(q))
              )
            : grupos;

          // Diagnóstico de búsqueda: contratos que coinciden pero no están en la lista, con el motivo
          const MES_CORTO = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];
          const enLista = new Set(gruposFiltrados.flatMap(g => g.contratos.map((c: any) => c.contrato)));
          const diagnostico = q ? radContratos
            .filter((c: any) => !enLista.has(c.contrato) && (
              String(c.contrato || '').toLowerCase().includes(q) ||
              String(c.nit || '').toLowerCase().includes(q) ||
              String(c.prestador || '').toLowerCase().includes(q)))
            .slice(0, 6)
            .map((c: any) => ({
              c,
              registrado: radContratoRegistrado(c),
              regs: ['RS', 'RC']
                .filter(reg => (radData?.registros || []).some((r: any) => r.contrato === c.contrato && (r.regimen || 'RS') === reg))
                .map(reg => ({
                  reg,
                  // Facturas radicadas tal como las guarda radicación (mes de facturación)
                  facturas: (() => {
                    const porMes: Record<string, { anio: number; mes: number; ok: boolean }> = {};
                    (radData?.registros || []).filter((r: any) => r.contrato === c.contrato && (r.regimen || 'RS') === reg).forEach((r: any) => {
                      const k = mesClave(r.periodo_anio, r.periodo_mes);
                      const ok = (r.n_usuarios > 0) || (r.n_servicios > 0) || (r.meses_rips > 0);
                      porMes[k] = { anio: r.periodo_anio, mes: r.periodo_mes, ok: !!porMes[k]?.ok || ok };
                    });
                    return Object.keys(porMes).sort().map(k => porMes[k]);
                  })(),
                  trims: TRIMS.map(t => {
                    const estados = t.meses.map(m => ({ m, e: radEstadoMes(c.contrato, t.anio, m, reg) }));
                    return {
                      t,
                      acta: radActaDeTrim(c.contrato, c.nit, reg, t),
                      completo: estados.every(x => x.e === 'ok'),
                      nada: estados.every(x => x.e === 'sin_radicar'),
                      faltan: estados.filter(x => x.e !== 'ok'),
                    };
                  }),
                })),
            })) : [];

          // ── Estadísticas globales de evaluación ──────────────────────────────
          const totalContratosApp = prestadores.length;
          const totalActasAnio = actas.length;
          // Porcentaje: trimestres completos evaluados vs trimestres completos posibles en radicación
          // (solo contratos registrados en app)
          let trimPosibleCycle = 0;
          let trimEvalCycle = 0;
          const evalByTrim: Record<string, number> = {};
          TRIMS.forEach(t => { evalByTrim[t.id] = 0; });
          // Por régimen
          const statReg: Record<string, { posible: number; eval: number }> = {
            RS: { posible: 0, eval: 0 },
            RC: { posible: 0, eval: 0 },
          };
          radContratos.forEach((c: any) => {
            if (!radContratoRegistrado(c)) return;
            const regsDeEsteContrato = [...new Set(
              (radData?.registros || [])
                .filter((r: any) => r.contrato === c.contrato)
                .map((r: any) => r.regimen || 'RS')
            )] as string[];
            regsDeEsteContrato.forEach(reg => {
              TRIMS.forEach(t => {
                if (!trimCompleto(c.contrato, t, reg)) return;
                trimPosibleCycle++;
                if (statReg[reg]) statReg[reg].posible++;
                if (trimActa(c.contrato, reg, t)) {
                  trimEvalCycle++;
                  evalByTrim[t.id] = (evalByTrim[t.id] || 0) + 1;
                  if (statReg[reg]) statReg[reg].eval++;
                }
              });
            });
          });
          const totalPosible = trimPosibleCycle;
          const pctAvance = trimPosibleCycle > 0 ? Math.round(trimEvalCycle / trimPosibleCycle * 100) : 0;

          return (
            <div className="grid grid-cols-[1fr_320px] gap-6 items-start">
            <div className={`glass-panel rounded-2xl p-4 border ${pendienteTotal > 0 ? 'border-emerald-200 dark:border-emerald-500/30' : 'border-slate-200 dark:border-slate-700/50'}`}>
              {/* Header compacto */}
              <div className="flex items-center gap-2 mb-2">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                <span className="text-xs font-bold text-slate-800 dark:text-slate-100">Listos para evaluar</span>
                {radFetching && <RefreshCw className="h-3 w-3 text-slate-400 animate-spin" />}
                {radData && pendienteTotal > 0 && (
                  <span className="text-[10px] font-medium bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 px-1.5 py-0.5 rounded-full">
                    {pendienteTotal} pendiente{pendienteTotal !== 1 ? 's' : ''}
                  </span>
                )}
                {radData && pendienteTotal === 0 && (
                  <span className="text-[10px] font-medium bg-slate-100 dark:bg-slate-700 text-slate-500 px-1.5 py-0.5 rounded-full">Todo evaluado ✓</span>
                )}
                <div className="ml-auto flex items-center gap-1">
                  {radData && (
                    <button onClick={() => setShowValidacion(true)}
                      className="text-[10px] px-2 py-0.5 rounded-lg border border-slate-200 dark:border-slate-600 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                      title="Comparar los prestadores creados en la app con lo radicado, mes a mes">
                      Validar prestadores
                    </button>
                  )}
                  <button onClick={() => { setRadData(null); setRadError(null); setRadFetching(true); setRadSelector(null); setRadFilesReady(null); setRadPreview(null);
                    fetch('https://radicacion.vercel.app/api/evaluar', { headers: { 'x-token': RAD_TOKEN }, cache: 'no-store' })
                      .then(r => r.ok ? r.json() : r.text().then(t2 => Promise.reject(`Error ${r.status}: ${t2}`)))
                      .then(d => { setRadData(d); setRadLastFetch(new Date().toLocaleTimeString('es-CO')); })
                      .catch((e: any) => setRadError(String(e?.message || e)))
                      .finally(() => setRadFetching(false));
                  }} disabled={radFetching} className="p-1 text-slate-400 hover:text-indigo-500 disabled:opacity-40 transition-colors" title="Actualizar">
                    <RefreshCw className={`h-3 w-3 ${radFetching ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              </div>

              {radError && <p className="text-[10px] text-red-500 bg-red-50 dark:bg-red-500/10 rounded-lg px-2 py-1.5 mb-2">{radError}</p>}
              {radFetching && !radData && (
                <div className="space-y-1.5">{[1,2,3].map(i => <div key={i} className="h-7 bg-slate-100 dark:bg-slate-700/60 rounded-lg animate-pulse" />)}</div>
              )}

              {/* Buscador */}
              {grupos.length > 0 && !radSelector && !radFilesReady && (
                <div className="relative mb-2">
                  <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3 w-3 text-slate-400" />
                  <input
                    type="text"
                    placeholder="Buscar prestador, NIT o contrato..."
                    value={radSearch}
                    onChange={e => setRadSearch(e.target.value)}
                    className="w-full pl-6 pr-3 py-1 text-[10px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-emerald-400"
                  />
                  {radSearch && (
                    <button onClick={() => setRadSearch('')} className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600">
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              )}

              {radData && grupos.length === 0 && <p className="text-[10px] text-slate-400 py-1">Sin radicaciones pendientes desde marzo 2026.</p>}
              {radData && gruposFiltrados.length === 0 && grupos.length > 0 && diagnostico.length === 0 && (
                <p className="text-[10px] text-slate-400 py-1">Sin resultados para "{radSearch}".</p>
              )}
              {diagnostico.length > 0 && !radSelector && !radFilesReady && (
                <div className="mb-2 space-y-1.5">
                  <p className="text-[10px] font-semibold text-slate-500">
                    {gruposFiltrados.length === 0 ? `"${radSearch}" no tiene trimestres listos para evaluar:` : 'Otros contratos que coinciden, sin trimestres listos:'}
                  </p>
                  {diagnostico.map(({ c, registrado, regs }) => (
                    <div key={c.contrato} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/40 px-2.5 py-1.5">
                      <div className="flex flex-wrap items-baseline gap-x-2 text-[10px]">
                        <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">{c.contrato}</span>
                        <span className="text-slate-500 truncate">{c.prestador}</span>
                        {!registrado && <span className="text-amber-600 font-semibold">· No registrado en la app</span>}
                      </div>
                      {registrado && regs.length === 0 && <p className="text-[10px] text-slate-400">Sin radicaciones.</p>}
                      {registrado && regs.map(({ reg, trims, facturas }) => (
                        <div key={reg} className="flex flex-wrap items-center gap-1 mt-1">
                          <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded ${reg === 'RC' ? 'bg-orange-100 text-orange-600 dark:bg-orange-500/20 dark:text-orange-400' : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400'}`}>
                            {reg === 'RC' ? 'Contributivo' : 'Subsidiado'}
                          </span>
                          {trims.filter(x => x.acta || !x.nada).map(({ t, acta, completo, faltan }) => (
                            <span key={t.id} title={acta ? `Acta ${acta.numero} · ${acta.periodoEvaluado}` : undefined}
                              className={`text-[9px] px-1.5 py-0.5 rounded border ${acta
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-700 dark:bg-emerald-500/10 dark:border-emerald-500/30 dark:text-emerald-300'
                                : completo
                                  ? 'bg-indigo-50 border-indigo-200 text-indigo-700 dark:bg-indigo-500/10 dark:border-indigo-500/30 dark:text-indigo-300'
                                  : 'bg-amber-50 border-amber-200 text-amber-800 dark:bg-amber-500/10 dark:border-amber-500/30 dark:text-amber-300'}`}>
                              <strong>{t.label}</strong>{' '}
                              {acta
                                ? `✓ ${esActaHistorica(acta) ? 'evaluado fuera de la app' : acta.numero}`
                                : completo
                                  ? 'listo'
                                  : `faltan ${faltan.map(f => f.e === 'en_cero'
                                      ? `${MES_CORTO[f.m - 1]} (RIPS en cero)`
                                      : `${MES_CORTO[f.m - 1]} (factura ${MES_CORTO[f.m % 12]} sin radicar)`).join(', ')}`}
                            </span>
                          ))}
                          <span className="basis-full text-[9px] text-slate-400">
                            Facturas radicadas: {facturas.length
                              ? facturas.map(f => `${MES_CORTO[f.mes - 1]}${f.anio !== 2026 ? ' ' + f.anio : ''}${f.ok ? '' : ' (en cero)'}`).join(' · ')
                              : 'ninguna'} — la factura de cada mes trae las atenciones del mes anterior.
                          </span>
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              )}

              {/* Lista agrupada por prestador — ultra compacta */}
              {gruposFiltrados.length > 0 && !radSelector && !radFilesReady && (
                <div className="space-y-1 max-h-64 overflow-y-auto custom-scroll pr-0.5">
                  {gruposFiltrados.map(g => {
                    const isOpen = radExpandedNits.has(g.nit);
                    const toggleNit = () => setRadExpandedNits(prev => {
                      const next = new Set(prev);
                      if (next.has(g.nit)) next.delete(g.nit); else next.add(g.nit);
                      return next;
                    });
                    const pFoundG = g.contratos.map((c: any) => prestadores.find(p => p.contrato === c.contrato)).find(Boolean) || null;
                    const activeMetas = pFoundG ? (pFoundG.metas || []).filter((m: any) => m.active && m.monthlyGoal > 0) : [];
                    return (
                    <div key={g.nit} className="rounded-lg border border-slate-100 dark:border-slate-700/50 overflow-hidden">
                      {/* Header clickeable para detalle */}
                      <button onClick={toggleNit} className="w-full bg-slate-50 dark:bg-slate-700/40 px-3 py-1.5 flex items-center gap-2 hover:bg-slate-100 dark:hover:bg-slate-700/60 transition-colors text-left">
                        <ChevronDown className={`h-3.5 w-3.5 text-slate-400 shrink-0 transition-transform duration-150 ${isOpen ? '' : '-rotate-90'}`} />
                        <span className="text-xs font-bold text-slate-700 dark:text-slate-200 truncate">{g.prestador}</span>
                        <span className="text-[10px] font-mono text-slate-400 ml-auto shrink-0">{g.nit}</span>
                      </button>
                      {/* Chips de contratos — SIEMPRE visibles */}
                      <div className="flex flex-col items-start divide-y divide-slate-100 dark:divide-slate-700/30 w-full bg-white dark:bg-slate-800/40">
                        {g.contratos.map((c: any) => {
                          const regsConMeses = c.regs.filter((reg: string) => mesesDispArray(c.contrato, reg).length > 0);
                          if (regsConMeses.length === 0) return null;
                          return (
                            <div key={c.contrato} className="px-3 py-1.5 inline-flex items-center gap-2 overflow-x-auto max-w-full">
                              <span className="text-[10px] font-mono text-slate-400 shrink-0">{c.contrato}</span>
                              <div className="flex items-center gap-2 shrink-0">
                                {regsConMeses.map((reg: string) => {
                                  const regColor = reg === 'RC' ? 'orange' : 'emerald';
                                  return (
                                    <span key={reg} className="flex items-center gap-1.5 shrink-0">
                                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded whitespace-nowrap ${regColor === 'orange' ? 'bg-orange-100 text-orange-600 dark:bg-orange-500/20 dark:text-orange-400' : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400'}`}>{reg === 'RC' ? 'Contributivo' : 'Subsidiado'}</span>
                                      {TRIMS.map(t => {
                                        const completo = trimCompleto(c.contrato, t, reg);
                                        const yaActa   = trimActa(c.contrato, reg, t);
                                        if (yaActa || !completo) return null;
                                        return (
                                          <button key={t.id}
                                            onClick={() => { setRadPreview({ c, reg, t, pFound: findPrestadorRad(c.contrato, c.nit, reg) ?? null }); setRadSelector(null); setRadFilesReady(null); }}
                                            disabled={!!radEvaluando}
                                            className={`px-2 py-0.5 rounded text-[10px] font-bold transition-all ${regColor === 'orange' ? 'bg-orange-500 hover:bg-orange-600' : 'bg-emerald-500 hover:bg-emerald-600'} text-white active:scale-95 disabled:opacity-50`}
                                          >{t.label}</button>
                                        );
                                      })}
                                      <button
                                        onClick={() => { const sel = new Set(mesesDispArray(c.contrato, reg).map(({ anio, mes }: any) => mkKey(anio, mes))); setRadSelector({ c, reg, selMeses: sel }); setRadFilesReady(null); setRadPreview(null); }}
                                        disabled={!!radEvaluando}
                                        className="flex items-center px-1.5 py-0.5 rounded text-slate-400 hover:text-indigo-500 border border-dashed border-slate-300 dark:border-slate-600 transition-colors"
                                        title="Seleccionar meses"
                                      ><Calendar className="h-4 w-4" /></button>
                                    </span>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                      {/* Detalle: metas + renuencias — visible al hacer clic en el prestador */}
                      {isOpen && (
                        <div className="bg-indigo-50/60 dark:bg-indigo-900/20 px-4 py-3 border-t border-indigo-100 dark:border-indigo-800/40">
                          {!pFoundG && <p className="text-xs text-amber-500">Prestador no registrado en la app</p>}
                          {pFoundG && activeMetas.length === 0 && <p className="text-xs text-slate-400">Sin metas activas configuradas</p>}
                          {pFoundG && activeMetas.length > 0 && (
                            <>
                              <p className="text-xs font-semibold text-indigo-700 dark:text-indigo-300 mb-2">
                                Metas — {pFoundG.tipoContrato || 'ASISTENCIAL'}
                              </p>
                              <div className="space-y-1">
                                {activeMetas.map((m: any) => {
                                  const renCount = renuncias.filter(r =>
                                    g.contratos.some((c: any) => c.contrato === r.contrato) &&
                                    r.tipoServicio === m.type
                                  ).length;
                                  return (
                                    <div key={m.type} className="flex items-center gap-2 text-xs">
                                      <span className="text-slate-600 dark:text-slate-300 truncate flex-1">{m.type}</span>
                                      <span className="font-mono text-indigo-600 dark:text-indigo-400 shrink-0">{m.monthlyGoal}/mes</span>
                                      {renCount > 0 && <span className="text-amber-500 font-medium shrink-0">+{renCount} ren.</span>}
                                    </div>
                                  );
                                })}
                              </div>
                              {(() => {
                                const totalRen = renuncias.filter(r => g.contratos.some((c: any) => c.contrato === r.contrato)).length;
                                return totalRen > 0 ? (
                                  <p className="text-xs text-amber-500 mt-2 font-medium">{totalRen} renuencia{totalRen !== 1 ? 's' : ''} registrada{totalRen !== 1 ? 's' : ''}</p>
                                ) : null;
                              })()}
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );})}
                </div>
              )}

              {/* Preview del trimestre — muestra metas y renuencias antes de evaluar */}
              {radPreview && !radSelector && !radFilesReady && (() => {
                const { c, reg, t, pFound } = radPreview;
                const regLabel = reg === 'RC' ? 'Contributivo' : 'Subsidiado';
                const regColor = reg === 'RC' ? 'orange' : 'emerald';
                const nMeses = t.meses.length;
                const activeMetas = pFound ? (pFound.metas || []).filter((m: any) => m.active && m.monthlyGoal > 0) : [];
                // Renuencias para este contrato/régimen en los meses del trimestre
                const regLabelFull = reg === 'RC' ? 'CONTRIBUTIVO' : 'SUBSIDIADO';
                const renPrest = renuncias.filter(r =>
                  (r.contrato === c.contrato || String(r.nit) === String(c.nit)) &&
                  (r.regimen || 'SUBSIDIADO').toUpperCase() === regLabelFull &&
                  t.mesesES.some(mes => (r.periodoEvaluado || '').toLowerCase().includes(mes.toLowerCase()))
                );
                const renByType: Record<string, number> = {};
                renPrest.forEach(r => { renByType[r.tipoServicio] = (renByType[r.tipoServicio] || 0) + 1; });
                const totalRen = renPrest.length;
                const cargandoPrev = radEvaluando === `${c.contrato}|${reg}|prev`;
                const doEvalDirect = async () => {
                  const key = `${c.contrato}|${reg}|prev`;
                  setRadEvaluando(key);
                  const archivos: File[] = [];
                  const mesesLabels: string[] = [];
                  const mesesESLabels: string[] = [];
                  const mesesOmitidos: string[] = [];
                  const MESES_FULL = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
                  for (const mes of t.meses as number[]) {
                    try {
                      const result = await fetchRipsMes(c.contrato, t.anio, mes, reg);
                      if ('error' in result) { mesesOmitidos.push(`${MESES_FULL[mes-1]} (${result.error})`); continue; }
                      const { txt } = result;
                      const hasRips = /ARCHIVO-USUARIOS|ARCHIVO-CONSULTAS|ARCHIVO-PROCEDIMIENTOS|ARCHIVO-URGENCIAS|ARCHIVO-MEDICAMENTOS/i.test(txt);
                      if (!txt || !hasRips) { mesesOmitidos.push(`${MESES_FULL[mes-1]} (sin datos RIPS)`); continue; }
                      archivos.push(new File([txt], `RIPS_${c.contrato}_${MESES_N[mes-1]}${t.anio}.txt`, { type: 'text/plain' }));
                      mesesLabels.push(MESES_N[mes - 1]);
                      mesesESLabels.push(`${MESES_FULL[mes - 1]} ${t.anio}`);
                    } catch (e: any) { mesesOmitidos.push(`${MESES_FULL[mes-1]} (${e.message})`); }
                  }
                  setRadEvaluando(null);
                  if (archivos.length === 0) {
                    setMessage({ type: 'error', text: `No se descargaron RIPS.${mesesOmitidos.length ? ' Omitidos: ' + mesesOmitidos.join(', ') : ''}` });
                    return;
                  }
                  if (mesesOmitidos.length > 0) {
                    setMessage({ type: 'info', text: `⚠️ Meses omitidos: ${mesesOmitidos.join(', ')}. Se continúa con ${archivos.length} mes(es).` });
                  }
                  const periodoStr = mesesESLabels.join(', ');
                  setRadPreview(null);
                  setRadFilesReady({ contrato: c.contrato, reg, prestador: c.prestador, files: archivos, meses: mesesLabels, pFound, periodoStr });
                };
                return (
                  <div className={`rounded-xl border-2 p-3 ${regColor === 'orange' ? 'border-orange-300 dark:border-orange-500/50 bg-orange-50 dark:bg-orange-500/10' : 'border-emerald-300 dark:border-emerald-500/50 bg-emerald-50 dark:bg-emerald-500/10'}`}>
                    {/* Header */}
                    <div className="flex items-start justify-between mb-2">
                      <div>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className={`text-[10px] font-black px-1.5 py-0.5 rounded ${regColor === 'orange' ? 'bg-orange-500 text-white' : 'bg-emerald-500 text-white'}`}>{t.label}</span>
                          <span className={`text-xs font-bold ${regColor === 'orange' ? 'text-orange-700 dark:text-orange-400' : 'text-emerald-700 dark:text-emerald-400'}`}>{regLabel}</span>
                          <span className="text-[9px] text-slate-500">{t.mesesES.join(' · ')}</span>
                        </div>
                        <p className="text-[10px] font-semibold text-slate-700 dark:text-slate-200 mt-0.5 truncate max-w-xs">{c.prestador}</p>
                        <p className="text-[9px] font-mono text-slate-400">{c.contrato}</p>
                      </div>
                      <button onClick={() => setRadPreview(null)} className="p-1 text-slate-400 hover:text-slate-600"><X className="h-3.5 w-3.5" /></button>
                    </div>
                    {/* Advertencia si no registrado */}
                    {!pFound && (
                      <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 mb-2">
                        <AlertTriangle className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                        <span className="text-[10px] text-amber-700 dark:text-amber-400">Prestador no registrado en la app. Se puede procesar pero no se asignarán metas.</span>
                      </div>
                    )}
                    {(() => {
                      const regFull = reg === 'RC' ? 'CONTRIBUTIVO' : 'SUBSIDIADO';
                      const regDe = (x: any) => (x?.regimen || 'SUBSIDIADO').toUpperCase();
                      const m = matchPrestadorRad(c.contrato, c.nit, reg);
                      const elegidoReg = !!pFound && regDe(pFound) === regFull;
                      // Registro del otro régimen para el mismo prestador (para detectar metas copiadas)
                      const mo = pFound ? matchPrestadorRad(pFound.contrato, pFound.nit, reg === 'RC' ? 'RS' : 'RC') : null;
                      const otro = mo && (mo.modo === 'exacto' || mo.modo === 'nit') && mo.p && mo.p.id !== pFound?.id ? mo.p : null;
                      const firma = (x: any) => (x?.metas || []).filter((mt: any) => mt.active && mt.monthlyGoal > 0)
                        .map((mt: any) => `${mt.type}:${mt.monthlyGoal}`).sort().join('|');
                      const identicas = elegidoReg && !!otro && !!firma(pFound) && firma(otro) === firma(pFound);
                      return (
                        <>
                          {m.candidatos.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1.5 mb-1 text-[10px] text-slate-500 dark:text-slate-400">
                              <span>Metas del contrato registrado:</span>
                              <select value={pFound?.id || ''}
                                onChange={e => { const np = prestadores.find(p => p.id === e.target.value) || null; setRadPreview(prev => prev ? { ...prev, pFound: np } : prev); }}
                                className="text-[10px] font-semibold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-600 rounded px-1.5 py-0.5 text-slate-700 dark:text-slate-200">
                                {!pFound && <option value="">— Seleccione —</option>}
                                {m.candidatos.map(p => (
                                  <option key={p.id} value={p.id}>{p.contrato} · {regDe(p)}</option>
                                ))}
                              </select>
                            </div>
                          )}
                          {pFound && !elegidoReg && (
                            <div className="flex items-start gap-1.5 px-2.5 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 mb-2">
                              <AlertTriangle className="h-3.5 w-3.5 text-amber-500 shrink-0 mt-0.5" />
                              <span className="text-[10px] text-amber-700 dark:text-amber-400">
                                No se encontró un registro <strong>{regLabel}</strong> para este prestador (contrato {c.contrato}, NIT {c.nit}).
                                Se muestran las metas del registro <strong>{regDe(pFound).toLowerCase()}</strong> {pFound.contrato}.
                                Elija el registro correcto en la lista o créelo en Mantenimiento (+ Contrato, régimen {regLabel}).
                              </span>
                            </div>
                          )}
                          {pFound && elegidoReg && m.modo === 'nit' && m.p?.id === pFound.id && (
                            <div className="flex items-start gap-1.5 px-2.5 py-1.5 rounded-lg bg-sky-50 dark:bg-sky-500/10 border border-sky-200 dark:border-sky-500/30 mb-2">
                              <AlertTriangle className="h-3.5 w-3.5 text-sky-500 shrink-0 mt-0.5" />
                              <span className="text-[10px] text-sky-700 dark:text-sky-300">
                                En radicación el contrato es <strong>{c.contrato}</strong>; el registro {regLabel} de este NIT está como <strong>{pFound.contrato}</strong>.
                                Se usan sus metas. Si no es el correcto, cámbielo en la lista.
                              </span>
                            </div>
                          )}
                          {identicas && (
                            <div className="flex items-start gap-1.5 px-2.5 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 mb-2">
                              <AlertTriangle className="h-3.5 w-3.5 text-amber-500 shrink-0 mt-0.5" />
                              <span className="text-[10px] text-amber-700 dark:text-amber-400">
                                Las metas de <strong>{regLabel}</strong> ({pFound.contrato}) son idénticas a las de <strong>{regDe(otro).toLowerCase()}</strong> ({otro?.contrato}).
                                Revíselas en Mantenimiento: cada régimen debe tener sus propias metas.
                              </span>
                            </div>
                          )}
                        </>
                      );
                    })()}
                    {/* Tabla de actividades */}
                    {activeMetas.length > 0 && (
                      <div className="mb-2">
                        <div className="text-[9px] font-bold text-slate-500 uppercase tracking-wide mb-1">Actividades contratadas ({nMeses} {nMeses === 1 ? 'mes' : 'meses'})</div>
                        <div className="rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden">
                          <table className="w-full text-[9px]">
                            <thead>
                              <tr className="bg-slate-50 dark:bg-slate-800/60">
                                <th className="text-left px-2 py-1 text-slate-500 font-semibold">Servicio</th>
                                <th className="text-right px-2 py-1 text-slate-500 font-semibold">Meta/mes</th>
                                <th className="text-right px-2 py-1 text-slate-500 font-semibold">Total</th>
                                <th className="text-right px-2 py-1 text-rose-500 font-semibold">Renuencias</th>
                              </tr>
                            </thead>
                            <tbody>
                              {activeMetas.map((m: any) => {
                                const ren = renByType[m.type] || 0;
                                return (
                                  <tr key={m.type} className="border-t border-slate-100 dark:border-slate-700/50 hover:bg-white/60 dark:hover:bg-slate-800/30">
                                    <td className="px-2 py-1 text-slate-700 dark:text-slate-300 font-medium">{m.type}</td>
                                    <td className="px-2 py-1 text-right text-slate-600 dark:text-slate-400 font-mono">{m.monthlyGoal.toLocaleString()}</td>
                                    <td className="px-2 py-1 text-right font-mono font-bold text-slate-700 dark:text-slate-200">{(m.monthlyGoal * nMeses).toLocaleString()}</td>
                                    <td className={`px-2 py-1 text-right font-mono font-bold ${ren > 0 ? 'text-rose-500' : 'text-slate-400'}`}>{ren > 0 ? ren : '—'}</td>
                                  </tr>
                                );
                              })}
                            </tbody>
                            {totalRen > 0 && (
                              <tfoot>
                                <tr className="bg-rose-50 dark:bg-rose-500/10 border-t border-rose-200 dark:border-rose-500/30">
                                  <td colSpan={3} className="px-2 py-1 text-[9px] font-bold text-rose-600 dark:text-rose-400">Total renuencias registradas</td>
                                  <td className="px-2 py-1 text-right font-mono font-bold text-rose-600 dark:text-rose-400">{totalRen}</td>
                                </tr>
                              </tfoot>
                            )}
                          </table>
                        </div>
                      </div>
                    )}
                    {/* Botones */}
                    <div className="flex items-center gap-2 flex-wrap mt-1">
                      <button
                        onClick={doEvalDirect}
                        disabled={cargandoPrev}
                        className={`flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white shadow-sm transition-all active:scale-95 disabled:opacity-60 ${regColor === 'orange' ? 'bg-orange-500 hover:bg-orange-600 disabled:bg-orange-300' : 'bg-emerald-500 hover:bg-emerald-600 disabled:bg-emerald-300'}`}
                      >
                        {cargandoPrev ? <><RefreshCw className="h-3.5 w-3.5 animate-spin" /> Descargando...</> : <><Download className="h-3.5 w-3.5" /> Descargar RIPS y evaluar</>}
                      </button>
                      <button
                        onClick={() => {
                          const sel = new Set(t.meses.map((m: number) => mkKey(t.anio, m)));
                          setRadSelector({ c, reg, selMeses: sel, pFound });
                          setRadPreview(null);
                        }}
                        className="flex items-center gap-1 px-3 py-2 rounded-xl text-xs text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-500/10 border border-dashed border-slate-300 dark:border-slate-600 transition-colors"
                      >
                        <Calendar className="h-3 w-3" /> Período personalizado
                      </button>
                    </div>
                  </div>
                );
              })()}

              {/* Selector de meses */}
              {radSelector && (() => {
                const { c, reg, selMeses } = radSelector;
                const regLabel = reg === 'RC' ? 'Contributivo' : 'Subsidiado';
                const regColor = reg === 'RC' ? 'orange' : 'emerald';
                const disponibles = mesesDispArray(c.contrato, reg);
                const toggleMes = (anio: number, mes: number) => {
                  const k = mkKey(anio, mes);
                  const next = new Set(selMeses);
                  if (next.has(k)) next.delete(k); else next.add(k);
                  setRadSelector({ ...radSelector, selMeses: next });
                };
                const selTrim = (t: typeof TRIMS[0]) => {
                  const s = new Set(t.meses.map(m => mkKey(t.anio, m)));
                  setRadSelector({ ...radSelector, selMeses: s });
                };
                const selTodo = () => {
                  const s = new Set(disponibles.map(({ anio, mes }) => mkKey(anio, mes)));
                  setRadSelector({ ...radSelector, selMeses: s });
                };
                const cargandoSel = radEvaluando === `${c.contrato}|${reg}|sel`;
                return (
                  <div className={`rounded-xl border-2 p-4 ${regColor === 'orange' ? 'border-orange-300 dark:border-orange-500/50 bg-orange-50 dark:bg-orange-500/10' : 'border-emerald-300 dark:border-emerald-500/50 bg-emerald-50 dark:bg-emerald-500/10'}`}>
                    <div className="flex items-center justify-between mb-2">
                      <div>
                        <span className={`text-xs font-bold ${regColor === 'orange' ? 'text-orange-700 dark:text-orange-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
                          Seleccionar período · {regLabel}
                        </span>
                        <p className="text-[9px] text-slate-500 mt-0.5">{c.prestador} — <span className="font-mono">{c.contrato}</span></p>
                      </div>
                      <button onClick={() => { setRadSelector(null); }} className="p-1 text-slate-400 hover:text-slate-600"><X className="h-3.5 w-3.5" /></button>
                    </div>
                    {/* Trimestres agrupados con sus meses */}
                    <div className="space-y-2 mb-4">
                      {TRIMS.map(t => {
                        const mesesDelTrim = t.meses.filter(m => tieneReg(c.contrato, t.anio, m, reg));
                        if (mesesDelTrim.length === 0) return null;
                        const yaEval = trimActa(c.contrato, reg, t);
                        const trimCompleto2 = t.meses.every(m => tieneReg(c.contrato, t.anio, m, reg));
                        const isSelTrim = mesesDelTrim.every(m => selMeses.has(mkKey(t.anio, m)));
                        const yearSuffix = t.anio === 2027 ? " '27" : '';
                        return (
                          <div key={t.id} className="rounded-lg border border-slate-200 dark:border-slate-700">
                            {/* Header del trimestre */}
                            <div className={`flex items-center gap-2 px-2.5 py-1.5 rounded-t-lg ${yaEval ? 'bg-slate-50 dark:bg-slate-800/60' : 'bg-white/60 dark:bg-slate-800/60'}`}>
                              <span className={`text-[10px] font-black w-8 ${regColor === 'orange' ? 'text-orange-600' : 'text-emerald-600'}`}>{t.label}</span>
                              {yaEval && <span className="flex items-center gap-1 text-[9px] text-slate-400 italic"><Check className="h-2.5 w-2.5" /> ya evaluado</span>}
                              {trimCompleto2 && (
                                <button onClick={() => selTrim(t)}
                                  className={`ml-auto text-[9px] font-bold px-2 py-0.5 rounded-md transition-colors ${isSelTrim ? (regColor === 'orange' ? 'bg-orange-500 text-white' : 'bg-emerald-500 text-white') : (regColor === 'orange' ? 'text-orange-600 hover:bg-orange-100 dark:hover:bg-orange-500/20' : 'text-emerald-600 hover:bg-emerald-100 dark:hover:bg-emerald-500/20')}`}
                                >{isSelTrim ? '✓ Seleccionado' : 'Seleccionar'}</button>
                              )}
                              {!trimCompleto2 && <span className="ml-auto text-[9px] text-slate-400">Parcial ({mesesDelTrim.length}/{t.meses.length})</span>}
                            </div>
                            {/* Meses del trimestre — siempre visibles y seleccionables */}
                            <div className="flex gap-1.5 px-2.5 py-2 flex-wrap">
                              {mesesDelTrim.map(mes => {
                                const k = mkKey(t.anio, mes);
                                const selM = selMeses.has(k);
                                return (
                                  <button key={k} onClick={() => toggleMes(t.anio, mes)}
                                    className={`px-2.5 py-1 rounded-lg text-[10px] font-mono font-bold border-2 transition-all active:scale-95 ${selM ? (regColor === 'orange' ? 'bg-orange-500 border-orange-500 text-white' : 'bg-emerald-500 border-emerald-500 text-white') : 'border-slate-300 dark:border-slate-600 text-slate-500 dark:text-slate-400 hover:border-slate-400 bg-white dark:bg-slate-800'}`}
                                  >{MESES_N[mes - 1]}{yearSuffix}</button>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    {/* Botón Todo + Descargar */}
                    <div className="flex items-center gap-2 flex-wrap">
                      <button onClick={selTodo}
                        className="px-3 py-1.5 rounded-lg text-[10px] font-bold border border-indigo-400 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-500/10 transition-colors"
                      >Seleccionar todo</button>
                      {selMeses.size > 0 && (
                        <span className="text-[10px] font-bold text-slate-500 bg-slate-100 dark:bg-slate-700 px-2 py-1 rounded-lg">
                          Meta ×{selMeses.size}
                        </span>
                      )}
                      <button
                        onClick={doDownload}
                        disabled={selMeses.size === 0 || cargandoSel}
                        className={`flex items-center gap-2 px-5 py-2 rounded-xl text-xs font-bold text-white shadow-sm transition-all active:scale-95 ${regColor === 'orange' ? 'bg-orange-500 hover:bg-orange-600 disabled:bg-orange-300' : 'bg-emerald-500 hover:bg-emerald-600 disabled:bg-emerald-300'} disabled:opacity-60`}
                      >
                        {cargandoSel ? <><RefreshCw className="h-3.5 w-3.5 animate-spin" /> Descargando {selMeses.size} mes{selMeses.size !== 1 ? 'es' : ''}...</> : <><Download className="h-3.5 w-3.5" /> Descargar {selMeses.size} mes{selMeses.size !== 1 ? 'es' : ''} seleccionado{selMeses.size !== 1 ? 's' : ''}</>}
                      </button>
                    </div>
                  </div>
                );
              })()}

              {/* Confirmación: archivos listos */}
              {radFilesReady && (() => {
                const rf = radFilesReady;
                const regLabel = rf.reg === 'RC' ? 'Contributivo' : 'Subsidiado';
                const regColor = rf.reg === 'RC' ? 'orange' : 'emerald';
                return (
                  <div className={`rounded-xl border-2 p-4 ${regColor === 'orange' ? 'border-orange-300 dark:border-orange-500/50 bg-orange-50 dark:bg-orange-500/10' : 'border-emerald-300 dark:border-emerald-500/50 bg-emerald-50 dark:bg-emerald-500/10'}`}>
                    <div className="flex items-start justify-between gap-2 mb-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <CheckCircle2 className={`h-4 w-4 ${regColor === 'orange' ? 'text-orange-500' : 'text-emerald-500'}`} />
                          <span className={`text-xs font-bold ${regColor === 'orange' ? 'text-orange-700 dark:text-orange-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
                            {rf.files.length} archivo{rf.files.length !== 1 ? 's' : ''} listos · {regLabel}
                          </span>
                        </div>
                        <p className="text-[10px] text-slate-500 mt-0.5 ml-6 truncate max-w-xs">{rf.prestador}</p>
                        <p className="text-[9px] font-mono text-slate-400 ml-6">{rf.contrato}</p>
                      </div>
                      <button onClick={() => setRadFilesReady(null)} className="p-1 text-slate-400 hover:text-slate-600 transition-colors shrink-0"><X className="h-3.5 w-3.5" /></button>
                    </div>
                    <div className="flex flex-wrap gap-1.5 mb-3 ml-6">
                      {rf.files.map((f, i) => (
                        <span key={i} className="flex items-center gap-1 text-[10px] bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 font-mono text-slate-600 dark:text-slate-300">
                          <FileText className="h-2.5 w-2.5 text-slate-400" />{rf.meses[i]} <span className="text-[8px] text-slate-400">{f.size < 1024 ? `${f.size}B` : `${(f.size/1024).toFixed(1)}KB`}</span>
                        </span>
                      ))}
                    </div>
                    <div className="flex gap-2 ml-6 flex-wrap">
                      <button
                        onClick={async () => {
                          radPeriodoOverride.current = rf.periodoStr || null;
                          radForcedScale.current = rf.meses.length;
                          if (rf.pFound) {
                            radForcedPrestId.current = rf.pFound.id;
                            radForcedReg.current = rf.reg === 'RC' ? 'CONTRIBUTIVO' : 'SUBSIDIADO';
                            handleLoadPrestadorMetas(rf.pFound);
                          }
                          setRegistros([]);
                          const dt = new DataTransfer();
                          rf.files.forEach(f => dt.items.add(f));
                          await processFiles(dt.files, null, null);
                          setRadFilesReady(null);
                          setMessage({ type: 'success', text: `✓ RIPS procesados: ${rf.meses.join(', ')} (${regLabel})` });
                        }}
                        className={`flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white shadow-sm transition-all active:scale-95 ${regColor === 'orange' ? 'bg-orange-500 hover:bg-orange-600' : 'bg-emerald-500 hover:bg-emerald-600'}`}
                      >
                        <Upload className="h-3.5 w-3.5" /> Procesar Datos
                      </button>
                      <button
                        onClick={async () => {
                          radPeriodoOverride.current = rf.periodoStr || null;
                          radForcedScale.current = rf.meses.length;
                          if (rf.pFound) {
                            radForcedPrestId.current = rf.pFound.id;
                            radForcedReg.current = rf.reg === 'RC' ? 'CONTRIBUTIVO' : 'SUBSIDIADO';
                            handleLoadPrestadorMetas(rf.pFound);
                            radPendingActa.current = { pFound: rf.pFound, reg: rf.reg };
                          }
                          setRegistros([]);
                          const dt = new DataTransfer();
                          rf.files.forEach(f => dt.items.add(f));
                          await processFiles(dt.files, null, null);
                          setRadFilesReady(null);
                          setMessage({ type: 'success', text: `✓ RIPS procesados: ${rf.meses.join(', ')} (${regLabel})` });
                        }}
                        className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm transition-all active:scale-95"
                      >
                        <ClipboardList className="h-3.5 w-3.5" /> Procesar y Generar Acta
                      </button>
                    </div>
                  </div>
                );
              })()}

              {radLastFetch && <p className="text-[9px] text-slate-400 mt-2 text-right">radicacion.vercel.app · {radLastFetch}</p>}
            </div>

            {/* ── Panel: Estado Global de Evaluación ── */}
            <div className="glass-panel rounded-2xl p-5 border border-slate-200 dark:border-slate-700/50 self-start">
              <div className="flex items-center gap-2 mb-3">
                <BarChart3 className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
                <span className="text-xs font-bold text-slate-800 dark:text-slate-100">Estado Global</span>
                <span className="text-[10px] text-slate-400 ml-auto">2026</span>
              </div>

              {/* Barra de avance */}
              <div className="mb-5">
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-xs text-slate-500">Avance general</span>
                  <span className="text-sm font-black" style={{ color: pctAvance >= 80 ? '#10b981' : pctAvance >= 50 ? '#6366f1' : '#f59e0b' }}>{pctAvance}%</span>
                </div>
                <div className="w-full h-3 bg-slate-100 dark:bg-slate-700 rounded-full overflow-hidden">
                  <div className="h-full rounded-full transition-all duration-500"
                    style={{ width: `${Math.min(pctAvance, 100)}%`, background: pctAvance >= 80 ? '#10b981' : pctAvance >= 50 ? '#6366f1' : '#f59e0b' }} />
                </div>
              </div>

              {/* Tarjetas de cifras — 2×2 con más espacio */}
              <div className="grid grid-cols-2 gap-3 mb-5">
                <div className="bg-slate-50 dark:bg-slate-700/40 rounded-xl px-3 py-3 text-center">
                  <p className="text-2xl font-black text-slate-800 dark:text-slate-100">{totalActasAnio}</p>
                  <p className="text-[10px] text-slate-500 mt-0.5">Actas generadas</p>
                </div>
                <div className="bg-emerald-50 dark:bg-emerald-500/10 rounded-xl px-3 py-3 text-center">
                  <p className="text-2xl font-black text-emerald-600 dark:text-emerald-400">{pendienteTotal}</p>
                  <p className="text-[10px] text-slate-500 mt-0.5">Pendientes</p>
                </div>
                <div className="bg-slate-50 dark:bg-slate-700/40 rounded-xl px-3 py-3 text-center">
                  <p className="text-2xl font-black text-slate-800 dark:text-slate-100">{totalContratosApp}</p>
                  <p className="text-[10px] text-slate-500 mt-0.5">Contratos app</p>
                </div>
                <div className="bg-indigo-50 dark:bg-indigo-500/10 rounded-xl px-3 py-3 text-center">
                  <p className="text-2xl font-black text-indigo-600 dark:text-indigo-400">{totalPosible}</p>
                  <p className="text-[10px] text-slate-500 mt-0.5">Radicados</p>
                </div>
              </div>

              {/* Por régimen */}
              <div className="grid grid-cols-2 gap-2 mb-5">
                {[{ reg: 'RS', label: 'Subsidiado', color: 'emerald' }, { reg: 'RC', label: 'Contributivo', color: 'orange' }].map(({ reg, label, color }) => {
                  const s = statReg[reg] || { posible: 0, eval: 0 };
                  const pend = s.posible - s.eval;
                  const pct = s.posible > 0 ? Math.round(s.eval / s.posible * 100) : 0;
                  return (
                    <div key={reg} className={`rounded-xl px-3 py-2.5 ${color === 'orange' ? 'bg-orange-50 dark:bg-orange-500/10' : 'bg-emerald-50 dark:bg-emerald-500/10'}`}>
                      <p className={`text-[10px] font-bold mb-1 ${color === 'orange' ? 'text-orange-600 dark:text-orange-400' : 'text-emerald-700 dark:text-emerald-400'}`}>{label}</p>
                      <div className="w-full h-1.5 bg-white/60 dark:bg-slate-700/40 rounded-full overflow-hidden mb-1.5">
                        <div className="h-full rounded-full transition-all" style={{ width: `${pct}%`, background: color === 'orange' ? '#f97316' : '#10b981' }} />
                      </div>
                      <div className="flex items-center justify-between text-[9px]">
                        <span className={`font-bold ${color === 'orange' ? 'text-orange-600 dark:text-orange-400' : 'text-emerald-600 dark:text-emerald-400'}`}>{pct}%</span>
                        <span className="text-slate-500">{s.eval}✓ {pend > 0 ? `· ${pend}⏳` : ''}</span>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Por trimestre */}
              <div className="space-y-2.5">
                <p className="text-xs font-semibold text-slate-500 mb-2">Avance por trimestre</p>
                {TRIMS.map(t => {
                  const n = evalByTrim[t.id] || 0;
                  const pend = todosContratos.reduce((acc: number, c: any) =>
                    acc + c.regs.filter((reg: string) => trimCompleto(c.contrato, t, reg) && !trimActa(c.contrato, reg, t)).length, 0);
                  const pct = n + pend > 0 ? Math.round(n / (n + pend) * 100) : (n > 0 ? 100 : 0);
                  return (
                    <div key={t.id} className="flex items-center gap-2.5">
                      <span className="text-xs font-bold text-slate-600 dark:text-slate-300 w-8 shrink-0">{t.label}</span>
                      <div className="flex-1 h-2 bg-slate-100 dark:bg-slate-700 rounded-full overflow-hidden">
                        <div className="h-full rounded-full transition-all"
                          style={{ width: `${pct}%`, background: pct === 100 ? '#10b981' : pct > 0 ? '#6366f1' : '#e2e8f0' }} />
                      </div>
                      <span className="text-[10px] font-mono text-emerald-600 dark:text-emerald-400 w-7 text-right shrink-0">{n}✓</span>
                      {pend > 0 && <span className="text-[10px] font-mono text-amber-500 w-7 text-right shrink-0">{pend}⏳</span>}
                    </div>
                  );
                })}
              </div>
            </div>
            </div>
          );
        })()}

        {/* --- Top Control Panel --- */}
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">

          {/* ── Prestadores Panel ── */}
          <section className="glass-panel rounded-2xl p-5 shadow-xl relative overflow-hidden">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-lg font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
                <Building2 className="h-5 w-5 text-indigo-500 dark:text-indigo-400" /> Prestadores
              </h2>
              {prestadoresAsistencial.length > 0 && (
                <button
                  onClick={() => { setActiveTab('mantenimiento'); setMaintTab('prestadores'); }}
                  className="text-xs text-indigo-500 hover:text-indigo-700 dark:text-indigo-400 dark:hover:text-indigo-200 transition-colors"
                >
                  Gestionar →
                </button>
              )}
            </div>

            {prestadoresAsistencial.length > 0 && (
              <div className="relative mb-3">
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
                <input
                  type="text"
                  placeholder="Buscar por contrato o nombre..."
                  value={searchPrestador}
                  onChange={e => setSearchPrestador(e.target.value)}
                  className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg outline-none focus:ring-2 focus:ring-indigo-500/30"
                />
              </div>
            )}

            {prestadoresAsistencial.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-10 gap-3 text-center">
                <Building2 className="h-10 w-10 text-slate-300 dark:text-slate-700" />
                <p className="text-sm text-slate-500 dark:text-slate-400">No hay prestadores configurados</p>
                <button
                  onClick={() => { setActiveTab('mantenimiento'); setMaintTab('prestadores'); }}
                  className="text-xs px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg transition-colors"
                >
                  + Agregar prestador
                </button>
              </div>
            ) : (
              <div className="space-y-2 max-h-[480px] overflow-y-auto custom-scroll pr-1">
                {dashGrupos.map(([nit, grupo]) => {
                  const nombre = grupo[0].nombre;
                  const municipio = grupo[0].municipio;
                  const isOpen = dashExpandedNits.has(nit);
                  const hasS = grupo.some(p => p.regimen !== 'CONTRIBUTIVO');
                  const hasC = grupo.some(p => p.regimen === 'CONTRIBUTIVO');
                  // Cada acta va al contrato de SU régimen; si ese registro no existe, queda en "sin registro en la app"
                  const regDeP = (x: any) => regimenDe(x);
                  const { delGrupo, porDestino, huerfanas } = repartirActasGrupo(grupo, actas);
                  // Contratos de este grupo a los que les falta un régimen (con o sin actas de ese régimen)
                  const grupoIdsDash = new Set(grupo.map(p => p.id));
                  const faltaDash = revisionRegimenes.faltantes.filter(f => f.base && grupoIdsDash.has(f.base.id));
                  const filasFalta = [
                    ...faltaDash.map(f => ({ f, contrato: f.contrato, regimen: f.regimen, lista: huerfanas.find(h => revisionRegimenes.claveDe(f.nit, h.contrato, h.regimen) === f.clave)?.actas || [] })),
                    ...huerfanas.filter(h => !faltaDash.some(f => revisionRegimenes.claveDe(f.nit, h.contrato, h.regimen) === f.clave))
                      .map(h => ({ f: revisionRegimenes.porClave[revisionRegimenes.claveDe(grupo[0].nit, h.contrato, h.regimen)], contrato: h.contrato, regimen: h.regimen, lista: h.actas })),
                  ];
                  const totalActas = delGrupo.length;
                  const filaActa = (a: Acta, regCard: string) => {
                    const cumpl = pctCumplimientoActa(a); // mismo cálculo del acta impresa
                    const col = cumpl >= 100 ? '#16a34a' : cumpl >= 80 ? '#ca8a04' : '#dc2626';
                    const hist = esActaHistorica(a);
                    const regA = String(a.regimen || regCard || 'SUBSIDIADO').toUpperCase();
                    const otroReg = regA !== regCard;
                    return (
                      <div key={a.id} className="flex items-center justify-between bg-white dark:bg-slate-900/60 rounded-lg px-2 py-1 border border-slate-100 dark:border-slate-800">
                        <div className="min-w-0 flex-1">
                          <span className="text-[10px] font-mono font-bold text-indigo-600 dark:text-indigo-400">{a.numero}</span>
                          {a.periodoEvaluado && <span className="text-[9px] text-slate-400 ml-1.5">{a.periodoEvaluado}</span>}
                          {otroReg && (
                            <span className={`text-[8px] font-bold ml-1.5 px-1 py-0.5 rounded ${regA === 'CONTRIBUTIVO' ? 'bg-orange-100 text-orange-600 dark:bg-orange-500/20 dark:text-orange-400' : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400'}`}
                              title={`Acta de régimen ${regA.toLowerCase()}`}>{regA === 'CONTRIBUTIVO' ? 'C' : 'S'}</span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {hist ? (
                            <span className="text-[9px] italic text-slate-500" title="Registrado desde la hoja de seguimiento: evaluado fuera de la app">Histórico</span>
                          ) : (<>
                          <div className="w-10 h-1 bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
                            <div className="h-1 rounded-full" style={{ width: `${cumpl}%`, backgroundColor: col }} />
                          </div>
                          <span className="text-[10px] font-bold w-8 text-right" style={{ color: col }}>{cumpl}%</span>
                          </>)}
                          <button onClick={e => { e.stopPropagation(); setInlineActa(sanitizeActaServicios({ ...a })); setActiveTab('actas'); }} className="text-[9px] px-1.5 py-0.5 bg-slate-100 dark:bg-slate-800 hover:bg-indigo-100 dark:hover:bg-indigo-500/20 text-slate-500 hover:text-indigo-600 dark:hover:text-indigo-300 rounded transition-colors">Ver</button>
                        </div>
                      </div>
                    );
                  };
                  return (
                    <div key={nit} className="rounded-xl border border-slate-200 dark:border-slate-700/60 overflow-hidden bg-slate-50/50 dark:bg-slate-800/30">
                      <button
                        onClick={() => setDashExpandedNits(prev => { const n = new Set(prev); n.has(nit) ? n.delete(nit) : n.add(nit); return n; })}
                        className="w-full flex items-center justify-between px-3 py-2.5 hover:bg-slate-100 dark:hover:bg-slate-800/60 transition-colors text-left"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="font-semibold text-sm text-slate-800 dark:text-slate-100 truncate">{nombre}</div>
                          <div className="flex gap-2 mt-0.5 flex-wrap">
                            <span className="text-[10px] text-slate-400 font-mono">NIT: {nit}</span>
                            {municipio && <span className="text-[10px] text-slate-400">📍 {municipio}</span>}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0 ml-2">
                          {hasS && <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-400">S</span>}
                          {hasC && <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-orange-100 dark:bg-orange-500/15 text-orange-700 dark:text-orange-400">C</span>}
                          {faltaDash.length > 0 && (
                            <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-500/15 text-amber-700 dark:text-amber-400"
                              title={faltaDash.map(f => `${f.contrato}: falta ${f.regimen.toLowerCase()}`).join('\n')}>
                              falta {[...new Set(faltaDash.map(f => f.regimen === 'CONTRIBUTIVO' ? 'C' : 'S'))].join('/')}
                            </span>
                          )}
                          <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${totalActas > 0 ? 'bg-indigo-100 dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300' : 'bg-slate-100 dark:bg-slate-800 text-slate-400'}`}>
                            {totalActas} acta{totalActas !== 1 ? 's' : ''}
                          </span>
                          <ChevronDown className={`h-3.5 w-3.5 text-slate-400 transition-transform duration-150 ${isOpen ? 'rotate-180' : ''}`} />
                        </div>
                      </button>
                      {isOpen && (
                        <div className="border-t border-slate-200 dark:border-slate-700 divide-y divide-slate-100 dark:divide-slate-800">
                          {grupo.map(p => {
                            const pActas = porDestino[p.id] || [];
                            const isC = p.regimen === 'CONTRIBUTIVO';
                            return (
                              <div key={p.id} className="px-3 py-2.5 space-y-1.5">
                                <div className="flex items-center justify-between">
                                  <div className={`flex items-center gap-2 px-2 py-1 rounded-lg border text-[10px] font-medium ${isC ? 'bg-orange-50 dark:bg-orange-500/10 border-orange-100 dark:border-orange-500/20' : 'bg-emerald-50 dark:bg-emerald-500/10 border-emerald-100 dark:border-emerald-500/20'}`}>
                                    <span className="font-mono text-slate-600 dark:text-slate-300">📋 {p.contrato}</span>
                                    <span className={`font-bold ${isC ? 'text-orange-600 dark:text-orange-400' : 'text-emerald-600 dark:text-emerald-400'}`}>{p.regimen || 'SUBSIDIADO'}</span>
                                  </div>
                                  <button onClick={e => { e.stopPropagation(); handleGenerarActa(p); }} className="text-[10px] px-2 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg transition-colors font-medium">+ Acta</button>
                                </div>
                                {pActas.length === 0 ? (
                                  <p className="text-[10px] text-slate-400 italic pl-1">Sin actas</p>
                                ) : (
                                  <div className="space-y-0.5 pl-1">
                                    {pActas.map(a => filaActa(a, regDeP(p)))}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                          {filasFalta.map(({ f, contrato: contratoH, regimen: regH, lista }) => {
                            const isCH = regH === 'CONTRIBUTIVO';
                            const rep0 = grupo[0];
                            const fCrear: FaltanteRegimen | undefined = f || (contratoH ? {
                              clave: revisionRegimenes.claveDe(rep0.nit, contratoH, regH), nit: rep0.nit, nombre: rep0.nombre, contrato: contratoH, regimen: regH, base: null, actas: lista,
                              plantilla: { nombre: rep0.nombre, nit: rep0.nit, departamento: rep0.departamento, municipio: rep0.municipio, vigencia: rep0.vigencia || '', repLegalIPS: rep0.repLegalIPS || '' },
                              propuesta: metasDesdeActas(lista, undefined, undefined),
                            } : undefined);
                            return (
                              <div key={`${contratoH}||${regH}`} className="px-3 py-2.5 space-y-1.5 bg-amber-50/50 dark:bg-amber-500/5">
                                <div className="flex items-center justify-between gap-2">
                                  <div className={`flex flex-wrap items-center gap-2 px-2 py-1 rounded-lg border border-dashed text-[10px] font-medium ${isCH ? 'border-orange-300 dark:border-orange-500/40' : 'border-emerald-300 dark:border-emerald-500/40'}`}>
                                    <span className="font-mono text-slate-600 dark:text-slate-300">📋 {contratoH || 'sin contrato'}</span>
                                    <span className={`font-bold ${isCH ? 'text-orange-600 dark:text-orange-400' : 'text-emerald-600 dark:text-emerald-400'}`}>{regH}</span>
                                    <span className="text-amber-700 dark:text-amber-400">· {f?.base ? 'falta este régimen' : 'sin registro en la app'}</span>
                                  </div>
                                  {isAdmin && fCrear && problemaFaltante(fCrear) && (
                                    <span className="text-[10px] text-red-600 dark:text-red-400 text-right">{problemaFaltante(fCrear)}</span>
                                  )}
                                  {isAdmin && fCrear && !problemaFaltante(fCrear) && (
                                    <button onClick={e => { e.stopPropagation(); abrirCrearRegimen(fCrear); }}
                                      className="text-[10px] px-2 py-1 bg-amber-500 hover:bg-amber-600 text-white rounded-lg transition-colors font-medium whitespace-nowrap"
                                      title={fCrear.propuesta.fuente ? `Crear el registro ${regH.toLowerCase()} con las metas de sus actas; las actas pasarán a él solas` : `Crear el registro ${regH.toLowerCase()} (metas en 0 para digitarlas)`}>
                                      + Crear {regH === 'CONTRIBUTIVO' ? 'Contributivo' : 'Subsidiado'}
                                    </button>
                                  )}
                                </div>
                                {lista.length > 0
                                  ? <div className="space-y-0.5 pl-1">{lista.map(a => filaActa(a, regH))}</div>
                                  : <p className="text-[10px] text-slate-400 italic pl-1">Sin actas de este régimen</p>}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Upload Panel */}
          <section className="glass-panel rounded-2xl p-6 shadow-xl flex flex-col relative overflow-hidden transition-all">
            <div className="absolute top-0 left-0 w-32 h-32 bg-blue-500/5 rounded-full blur-3xl -z-10"></div>
            <h2 className="text-lg font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2 mb-5">
              <Database className="h-5 w-5 text-blue-500 dark:text-blue-400" /> Carga de Datos
            </h2>
            
            <form
              className="flex-1 flex flex-col gap-6 justify-between"
              onSubmit={(e) => {
                e.preventDefault();
                const form = e.target as HTMLFormElement;
                const rFiles = (form.elements.namedItem('rips') as HTMLInputElement)?.files || null;
                const cFile  = (form.elements.namedItem('cups') as HTMLInputElement)?.files?.[0] || null;
                const jFiles = (form.elements.namedItem('json') as HTMLInputElement)?.files || null;
                processFiles(rFiles, cFile, jFiles);
              }}
            >
              {/* Prestador autocomplete */}
              {prestadores.length > 0 && (() => {
                const selectedPrest = detectedPrestadorId ? prestadores.find(x => x.id === detectedPrestadorId) : null;
                const q = prestSearch.toLowerCase();
                const filtered = prestadores.filter(p =>
                  !q || p.contrato.toLowerCase().includes(q) ||
                  p.nombre.toLowerCase().includes(q) ||
                  (p.regimen || 'SUBSIDIADO').toLowerCase().includes(q)
                );
                return (
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wide">Prestador</label>
                    {selectedPrest ? (
                      <div className="flex items-center gap-2 px-3 py-2 rounded-xl border border-indigo-400 bg-indigo-50 dark:bg-indigo-900/30 dark:border-indigo-600">
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-semibold text-slate-800 dark:text-slate-100 truncate">{selectedPrest.nombre}</p>
                          <p className="text-xs text-slate-500 dark:text-slate-400">{selectedPrest.contrato} — {selectedPrest.regimen || 'SUBSIDIADO'}</p>
                        </div>
                        <button type="button" onClick={() => { setDetectedPrestadorId(null); setPrestSearch(''); }}
                          className="shrink-0 text-slate-400 hover:text-red-500 transition-colors text-lg leading-none font-bold">×</button>
                      </div>
                    ) : (
                      <div className="relative">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
                        <input
                          type="text"
                          placeholder="Buscar por contrato, nombre o régimen..."
                          value={prestSearch}
                          onChange={e => { setPrestSearch(e.target.value); setShowPrestDropdown(true); }}
                          onFocus={() => setShowPrestDropdown(true)}
                          onBlur={() => setTimeout(() => setShowPrestDropdown(false), 150)}
                          className="w-full pl-9 pr-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                        {showPrestDropdown && filtered.length > 0 && (
                          <ul className="absolute z-50 mt-1 w-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl max-h-56 overflow-y-auto custom-scroll">
                            {filtered.map(p => (
                              <li key={p.id}
                                onMouseDown={() => { handleLoadPrestadorMetas(p); setPrestSearch(''); setShowPrestDropdown(false); }}
                                className="px-3 py-2 cursor-pointer hover:bg-indigo-50 dark:hover:bg-indigo-900/30 transition-colors border-b border-slate-100 dark:border-slate-700 last:border-0">
                                <p className="text-sm font-medium text-slate-800 dark:text-slate-100">{p.nombre}</p>
                                <p className="text-xs text-slate-500 dark:text-slate-400">{p.contrato} — {p.regimen || 'SUBSIDIADO'}</p>
                              </li>
                            ))}
                          </ul>
                        )}
                        {showPrestDropdown && prestSearch && filtered.length === 0 && (
                          <div className="absolute z-50 mt-1 w-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl px-3 py-3 text-sm text-slate-400 text-center">
                            Sin resultados
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* TXT Drop Zone */}
                <div className="space-y-2">
                  <label className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wide">
                    Archivos RIPS (.txt)
                  </label>
                  <div className="relative group">
                    <input name="rips" type="file" multiple accept=".txt" className="hidden" id="file-rips" onChange={(e) => { const files = Array.from(e.target.files || []) as File[]; setRipsFileNames(files.map(f => f.name)); }} />
                    <label
                      htmlFor="file-rips"
                      className={`flex flex-col items-center justify-center w-full h-24 px-4 border-2 border-dashed rounded-xl cursor-pointer transition-all duration-300 ${ripsFileNames.length > 0 ? 'border-blue-500 bg-blue-50/50 dark:bg-blue-500/5' : 'border-slate-300 dark:border-slate-700 bg-slate-50/50 dark:bg-transparent hover:border-blue-500 dark:hover:border-blue-500 hover:bg-slate-100 dark:hover:bg-slate-800/50 group-hover:shadow-[0_0_15px_rgba(59,130,246,0.1)]'}`}
                    >
                      {ripsFileNames.length > 0 ? (
                        <>
                          <CheckCircle className="h-6 w-6 text-blue-500 mb-1" />
                          <span className="text-xs text-blue-600 dark:text-blue-400 font-semibold text-center">{ripsFileNames.length} archivo{ripsFileNames.length > 1 ? 's' : ''} listo{ripsFileNames.length > 1 ? 's' : ''}</span>
                        </>
                      ) : (
                        <>
                          <FileText className="h-8 w-8 text-slate-400 dark:text-slate-500 group-hover:text-blue-500 dark:group-hover:text-blue-400 transition-colors mb-2" />
                          <span className="text-xs text-slate-500 dark:text-slate-400 font-medium group-hover:text-blue-600 dark:group-hover:text-blue-300">Seleccionar TXT</span>
                        </>
                      )}
                    </label>
                  </div>
                </div>

                {/* JSON Drop Zone */}
                <div className="space-y-2">
                  <label className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wide">
                    RIPS JSON (.json)
                  </label>
                  <div className="relative group">
                    <input name="json" type="file" multiple accept=".json" className="hidden" id="file-json" onChange={(e) => { const files = Array.from(e.target.files || []) as File[]; setJsonFileNames(files.map(f => f.name)); }} />
                    <label
                      htmlFor="file-json"
                      className={`flex flex-col items-center justify-center w-full h-24 px-4 border-2 border-dashed rounded-xl cursor-pointer transition-all duration-300 ${jsonFileNames.length > 0 ? 'border-emerald-500 bg-emerald-50/50 dark:bg-emerald-500/5' : 'border-slate-300 dark:border-slate-700 bg-slate-50/50 dark:bg-transparent hover:border-emerald-500 dark:hover:border-emerald-500 hover:bg-slate-100 dark:hover:bg-slate-800/50 group-hover:shadow-[0_0_15px_rgba(16,185,129,0.1)]'}`}
                    >
                      {jsonFileNames.length > 0 ? (
                        <>
                          <CheckCircle className="h-6 w-6 text-emerald-500 mb-1" />
                          <span className="text-xs text-emerald-600 dark:text-emerald-400 font-semibold text-center">{jsonFileNames.length} archivo{jsonFileNames.length > 1 ? 's' : ''} listo{jsonFileNames.length > 1 ? 's' : ''}</span>
                        </>
                      ) : (
                        <>
                          <FileJson className="h-8 w-8 text-slate-400 dark:text-slate-500 group-hover:text-emerald-500 dark:group-hover:text-emerald-400 transition-colors mb-2" />
                          <span className="text-xs text-slate-500 dark:text-slate-400 font-medium group-hover:text-emerald-600 dark:group-hover:text-emerald-300">Seleccionar JSON</span>
                        </>
                      )}
                    </label>
                  </div>
                </div>

              </div>

              <div className="grid grid-cols-2 gap-3 mt-auto">
                <div className="col-span-2 flex gap-2">
                  <button
                    type="submit"
                    disabled={isProcessing}
                    className="flex-1 bg-gradient-to-r from-blue-600 to-cyan-600 hover:from-blue-700 hover:to-cyan-700 text-white font-bold py-2.5 px-4 rounded-xl shadow-lg shadow-blue-500/20 dark:shadow-blue-900/20 transition-all active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed flex justify-center items-center gap-2"
                  >
                    {isProcessing ? (
                      <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    ) : (
                      <><Upload className="h-4 w-4" /> Procesar Data</>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={handleClearData}
                    className="flex items-center gap-2 px-4 py-2.5 bg-white dark:bg-slate-800/50 hover:bg-red-50 dark:hover:bg-red-500/10 text-slate-600 dark:text-slate-300 hover:text-red-600 dark:hover:text-red-400 border border-slate-200 dark:border-slate-700 hover:border-red-200 dark:hover:border-red-500/30 rounded-xl text-sm font-medium transition-all shadow-sm"
                    title="Limpiar RIPS cargados"
                  >
                    <Trash2 className="h-4 w-4" /> Limpiar RIPS
                  </button>
                </div>

                 <div className="flex flex-col gap-1">
                  <button 
                    type="button"
                    onClick={handleExportRipsOrganizados}
                    disabled={registros.length === 0}
                    className="w-full py-2.5 px-4 bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/30 rounded-xl hover:bg-emerald-200 dark:hover:bg-emerald-500/30 hover:text-emerald-900 dark:hover:text-emerald-100 disabled:opacity-50 transition-all shadow-sm hover:shadow active:scale-95 flex justify-center items-center gap-2"
                  >
                    <FileSpreadsheet className="h-4 w-4" /> RIPS Excel
                  </button>
                   <span className="text-[10px] text-center text-slate-400 dark:text-slate-500 font-medium truncate">Segmentado</span>
                </div>

                <div className="flex flex-col gap-1">
                  <button 
                    type="button"
                    onClick={handleExportGlobal}
                    disabled={registros.length === 0}
                    className="w-full py-2.5 px-4 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 rounded-xl hover:bg-slate-200 dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white disabled:opacity-50 transition-all shadow-sm hover:shadow active:scale-95 flex justify-center items-center gap-2"
                  >
                    <Download className="h-4 w-4" /> Global
                  </button>
                   <span className="text-[10px] text-center text-slate-400 dark:text-slate-500 font-medium truncate">Ranking/KPI</span>
                </div>

                {isAdmin && duplicatesList.length > 0 && (
                   <div className="col-span-2 flex flex-col gap-1 mt-1">
                    <button
                      type="button"
                      onClick={() => setShowDuplicates(true)}
                      className="w-full py-2.5 px-4 bg-amber-100 dark:bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-500/30 rounded-xl hover:bg-amber-200 dark:hover:bg-amber-500/30 hover:text-amber-900 dark:hover:text-amber-100 disabled:opacity-50 transition-all shadow-sm hover:shadow active:scale-95 flex justify-center items-center gap-2"
                    >
                      <FileWarning className="h-4 w-4" /> Auditoría Duplicados ({duplicatesList.length})
                    </button>
                  </div>
                )}
                {registros.length > 0 && (
                  <div className="col-span-2 flex flex-col gap-1 mt-1">
                    <button
                      type="button"
                      onClick={() => {
                        const p = detectedPrestadorId ? prestadores.find(x => x.id === detectedPrestadorId) : null;
                        if (p) handleGenerarActa(p);
                        else setMessage({ type: 'error', text: 'Selecciona un prestador arriba primero.' });
                      }}
                      className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-sm font-medium transition-all shadow-md shadow-indigo-500/20"
                    >
                      <ClipboardList className="h-4 w-4" /> Generar Acta
                    </button>
                  </div>
                )}
              </div>
            </form>
          </section>
        </div>

        {/* --- Renuencias y Búsquedas Fallidas (Admin only) --- */}
        {isAdmin && metas.some(m => m.active) && (
          <section className="glass-panel rounded-2xl p-5 shadow-xl animate-in fade-in duration-300">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
                <FileWarning className="h-5 w-5 text-amber-500" />
                Renuencias y Búsquedas Fallidas
              </h2>
              <div className="flex items-center gap-2">
                <span className="text-[10px] text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/20 px-2 py-0.5 rounded-full font-semibold">Se suman al ejecutado</span>
                {metas.some(m => (m.renuencias || 0) > 0) && (
                  <button
                    onClick={() => setMetas(prev => prev.map(m => ({ ...m, renuencias: 0 })))}
                    className="text-[10px] text-slate-500 hover:text-red-600 dark:hover:text-red-400 border border-slate-200 dark:border-slate-700 hover:border-red-300 dark:hover:border-red-500/40 px-2 py-0.5 rounded-full transition-colors font-medium"
                    title="Poner todos los valores en cero"
                  >
                    Limpiar todo
                  </button>
                )}
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-3">
              {(() => {
                // Usar chartData como fuente de verdad: los mismos servicios que aparecen
                // en la gráfica aparecen aquí — sin importar el tipo de contrato detectado.
                const chartTypes = new Set(chartData.map(d => d.name));
                return metas.filter(m => m.active && (chartTypes.has(m.type) || (typeCount[m.type] || 0) > 0)).map((m, idx) => {
                  const ripsCount = typeCount[m.type] || 0;
                  const ren = m.renuencias || 0;
                  const total = ripsCount + ren;
                  return (
                    <div key={idx} className="flex flex-col gap-1.5 bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 rounded-xl p-3">
                      <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wide leading-tight line-clamp-2">{m.type}</span>
                      <div className="flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400">
                        <span className="font-mono text-slate-700 dark:text-slate-300">{ripsCount.toLocaleString()}</span>
                        <span>RIPS</span>
                        {ren > 0 && <span className="text-amber-500 font-bold">+{ren.toLocaleString()} ren.</span>}
                      </div>
                      <input
                        type="number" min="0"
                        value={ren}
                        onChange={e => setMetas(prev => prev.map(x => x.type === m.type ? { ...x, renuencias: Math.max(0, Number(e.target.value)) } : x))}
                        className="w-full bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-500/30 rounded-lg px-2 py-1 text-center text-sm font-bold text-amber-600 dark:text-amber-400 focus:ring-2 focus:ring-amber-500/30 outline-none"
                        placeholder="0"
                      />
                      <span className="text-[10px] text-center text-slate-400">Total: <strong className="text-slate-700 dark:text-slate-200">{total.toLocaleString()}</strong></span>
                    </div>
                  );
                });
              })()}
            </div>
          </section>
        )}

        {/* --- KPI Cards --- */}
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
          <KpiCard 
            label="Actividades Totales" 
            value={stats.totalActivities.toLocaleString()} 
            icon={<Activity className="h-6 w-6 text-blue-500 dark:text-blue-400" />}
            trend="global"
            color="blue"
          />
          <KpiCard 
            label="Total Usuarios" 
            value={stats.totalPatients.toLocaleString()} 
            icon={<UserCheck className="h-6 w-6 text-emerald-500 dark:text-emerald-400" />} 
            trend="distinct"
            color="emerald"
          />
          <KpiCard 
            label="CUPS Más Frecuente" 
            value={stats.topCupsName || stats.topCupsCode} 
            sub={`${stats.topCupsCode} • ${stats.topCupsCount} usos`}
            icon={<BarChart3 className="h-6 w-6 text-purple-500 dark:text-purple-400" />} 
            trend="top"
            color="purple"
          />
           <KpiCard 
            label="Paciente Mayor Uso" 
            value={stats.topPatientId} 
            sub={stats.topPatientName ? `${stats.topPatientCount} atenciones` : ""}
            icon={<Users className="h-6 w-6 text-orange-500 dark:text-orange-400" />} 
            trend="user"
            color="orange"
          />
        </section>

        {/* --- Empty State --- */}
        {registros.length === 0 && (
          <div className="glass-panel rounded-2xl p-10 flex flex-col items-center justify-center text-center gap-5 border-2 border-dashed border-slate-300 dark:border-slate-700/70 animate-in fade-in duration-500">
            <div className="p-4 bg-indigo-100 dark:bg-indigo-500/10 rounded-full">
              <Activity className="h-10 w-10 text-indigo-500 dark:text-indigo-400" />
            </div>
            <div>
              <h3 className="text-lg font-bold text-slate-700 dark:text-slate-200 mb-1">Sin datos cargados</h3>
              <p className="text-sm text-slate-500 dark:text-slate-400 max-w-md">Sigue los pasos para comenzar el análisis de RIPS</p>
            </div>
            <div className="flex flex-col sm:flex-row gap-3 mt-1 text-sm">
              <div className="flex items-center gap-2.5 bg-blue-50 dark:bg-blue-500/10 text-blue-700 dark:text-blue-300 px-4 py-3 rounded-xl border border-blue-200 dark:border-blue-500/20">
                <span className="w-6 h-6 rounded-full bg-blue-500 text-white text-xs font-bold flex items-center justify-center flex-shrink-0">1</span>
                Configura las metas mensuales
              </div>
              <div className="flex items-center gap-2.5 bg-purple-50 dark:bg-purple-500/10 text-purple-700 dark:text-purple-300 px-4 py-3 rounded-xl border border-purple-200 dark:border-purple-500/20">
                <span className="w-6 h-6 rounded-full bg-purple-500 text-white text-xs font-bold flex items-center justify-center flex-shrink-0">2</span>
                Carga archivos RIPS (.txt)
              </div>
              <div className="flex items-center gap-2.5 bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 px-4 py-3 rounded-xl border border-emerald-200 dark:border-emerald-500/20">
                <span className="w-6 h-6 rounded-full bg-emerald-500 text-white text-xs font-bold flex items-center justify-center flex-shrink-0">3</span>
                Analiza KPIs y genera reportes
              </div>
            </div>
          </div>
        )}

        {/* --- Charts --- */}
        {registros.length > 0 && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 animate-in fade-in slide-in-from-bottom-8 duration-500">
            <div className="glass-panel rounded-2xl p-6 shadow-xl h-[550px]">
              <div className="flex items-center justify-between mb-6">
                <h3 className="text-slate-800 dark:text-slate-100 font-bold text-sm flex items-center gap-2">
                  <div className={`w-1 h-4 rounded-full ${isAuditMode ? 'bg-indigo-500' : 'bg-blue-500'}`}></div>
                  {isAuditMode ? 'Auditoría de RIPS (sin prestador)' : 'Producción (Cantidad)'}
                </h3>
                {isAuditMode ? (
                  <span className="text-[11px] font-bold px-2.5 py-1 rounded-full bg-indigo-100 dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-500/30">
                    Modo Auditoría — selecciona un prestador para ver metas
                  </span>
                ) : scale > 1 && (
                  <span className="text-[11px] font-bold px-2.5 py-1 rounded-full bg-indigo-100 dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-500/30">
                    Meta × {scale} {scale === 12 ? 'meses (anual)' : `meses`}
                  </span>
                )}
              </div>
              <div className="h-[450px] w-full min-w-0">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData} margin={{ top: 20, right: 30, left: 20, bottom: 120 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke={chartColors.grid} vertical={false} />
                    <XAxis 
                      dataKey="name" 
                      stroke={chartColors.text}
                      fontSize={11} 
                      tickLine={false} 
                      axisLine={false} 
                      angle={-45}
                      textAnchor="end"
                      interval={0}
                      height={100}
                      tickFormatter={formatXAxis}
                    />
                    <YAxis stroke={chartColors.text} fontSize={11} tickLine={false} axisLine={false} />
                    <Tooltip 
                      contentStyle={{ backgroundColor: chartColors.tooltipBg, borderColor: chartColors.tooltipBorder, borderRadius: '8px', color: chartColors.tooltipText, boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.1)' }}
                      cursor={{fill: chartColors.grid, opacity: 0.5}}
                    />
                    <Legend verticalAlign="top" height={36}/>
                    <Bar dataKey="ejecutado" name="Ejecutado (Real)" fill="#10b981" radius={[4, 4, 0, 0]} isAnimationActive={false} maxBarSize={120}>
                      <LabelList dataKey="ejecutado" position="top" fill={theme === 'dark' ? "#ffffff" : "#0f172a"} fontSize={10} />
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="glass-panel rounded-2xl p-6 shadow-xl h-[550px]">
              <h3 className="text-slate-800 dark:text-slate-100 font-bold mb-6 text-sm flex items-center gap-2">
                <div className="w-1 h-4 bg-emerald-500 rounded-full"></div> % Cumplimiento (Tope 100%)
              </h3>
              <div className="h-[450px] w-full min-w-0">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData} margin={{ top: 20, right: 30, left: 20, bottom: 160 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke={chartColors.grid} vertical={false} />
                    <XAxis
                      dataKey="name"
                      stroke={chartColors.text}
                      fontSize={10}
                      tickLine={false}
                      axisLine={false}
                      angle={-45}
                      textAnchor="end"
                      interval={0}
                      height={150}
                      tickFormatter={formatXAxis}
                    />
                    <YAxis domain={[0, 100]} stroke={chartColors.text} fontSize={11} tickLine={false} axisLine={false} />
                    <Tooltip 
                      contentStyle={{ backgroundColor: chartColors.tooltipBg, borderColor: chartColors.tooltipBorder, borderRadius: '8px', color: chartColors.tooltipText }}
                      cursor={{fill: chartColors.grid, opacity: 0.5}}
                      formatter={(val: number) => `${val}%`}
                    />
                    <Legend verticalAlign="top" height={36} payload={[
                      { value: '%', type: 'rect', color: '#10b981' }
                    ]}/>
                    <ReferenceLine y={80} stroke="#eab308" strokeDasharray="3 3" />
                    <ReferenceLine y={100} stroke="#10b981" strokeDasharray="3 3" />
                    <Bar dataKey="cumplimiento" name="%" radius={[4, 4, 0, 0]} minPointSize={3} isAnimationActive={false} maxBarSize={120}>
                      {chartData.map((entry, index) => (
                        <Cell key={`cell-${index}`} fill={entry.color} />
                      ))}
                      <LabelList dataKey="cumplimiento" position="top" formatter={(val: number) => `${val}%`} fill={theme === 'dark' ? "#ffffff" : "#0f172a"} fontSize={10} />
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>
        )}

        {/* --- Tables --- */}
        {registros.length > 0 && (
          <div className="grid grid-cols-1 2xl:grid-cols-5 gap-8 animate-in fade-in slide-in-from-bottom-8 duration-700">
            
            {/* Ranking Pacientes (Full Width Enhanced) */}
            <div className="2xl:col-span-3 glass-panel rounded-2xl overflow-hidden shadow-2xl flex flex-col h-[650px]">
              <div className="p-5 border-b border-slate-200 dark:border-slate-800/50 bg-slate-50/50 dark:bg-slate-900/30 flex justify-between items-center flex-shrink-0">
                <h3 className="text-slate-800 dark:text-slate-100 font-bold text-base flex items-center gap-2">
                  <div className="p-1.5 bg-orange-500/10 rounded-lg">
                    <Users className="h-5 w-5 text-orange-500 dark:text-orange-400" />
                  </div>
                  Ranking de Usuarios
                </h3>
                <div className="flex items-center gap-3">
                  <span className="text-xs font-mono text-slate-500 bg-slate-100 dark:bg-slate-900 px-2 py-1 rounded">Total: {rankingPacientes.length}</span>
                  <button 
                    onClick={handleExportRankingPacientes}
                    className="p-1.5 rounded-lg bg-emerald-100 dark:bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-200 dark:hover:bg-emerald-500/20 transition-all border border-emerald-200 dark:border-emerald-500/20 shadow-sm"
                    title="Descargar Ranking Pacientes"
                  >
                    <Download className="h-4 w-4" />
                  </button>
                </div>
              </div>
              
              <div className="overflow-auto custom-scroll flex-1">
                <table className="w-full text-left border-collapse">
                  <thead className="bg-slate-100/90 dark:bg-slate-950/80 text-slate-500 dark:text-slate-400 text-xs uppercase tracking-wider sticky top-0 z-10 backdrop-blur-sm shadow-sm">
                    <tr>
                      <th className="p-4 font-semibold w-12 text-center">#</th>
                      <th className="p-4 font-semibold">Paciente</th>
                      <th className="p-4 font-semibold">Nombre Completo</th>
                      <th className="p-4 font-semibold text-center w-20">Sexo</th>
                      <th className="p-4 font-semibold text-center w-24">Edad</th>
                      <th className="p-4 font-semibold">Grupo Etario</th>
                      <th className="p-4 font-semibold text-right">Total</th>
                      <th className="p-4 font-semibold">Historial (CUPS y Fechas)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800/50 text-sm">
                    {currentPatData.map((item, i) => (
                      <tr key={i} className="group hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors duration-150">
                        <td className="p-4 text-center text-slate-500 dark:text-slate-600 group-hover:text-slate-700 dark:group-hover:text-slate-400">{(pagePat - 1) * ITEMS_PER_PAGE + i + 1}</td>
                        <td className="p-4 font-mono text-orange-600 dark:text-orange-300 font-medium">{item.PacienteId}</td>
                        <td className="p-4 text-slate-700 dark:text-slate-300 font-medium truncate max-w-[200px]">
                          {item.Nombre}
                        </td>
                        <td className="p-4 text-center text-slate-500 dark:text-slate-400">
                          <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${item.Sexo === 'F' ? 'bg-pink-100 dark:bg-pink-500/10 text-pink-600 dark:text-pink-400' : item.Sexo === 'M' ? 'bg-blue-100 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400' : 'bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-400'}`}>
                            {item.Sexo}
                          </span>
                        </td>
                        <td className="p-4 text-center text-slate-600 dark:text-slate-400">{item.Edad}</td>
                        <td className="p-4 text-slate-500 dark:text-slate-400 text-xs">{item.GrupoEtario}</td>
                        <td className="p-4 text-right">
                          <span className="inline-block min-w-[30px] text-center bg-slate-100 dark:bg-slate-800 text-emerald-600 dark:text-emerald-400 font-bold px-2 py-1 rounded border border-slate-200 dark:border-slate-700">
                            {item.TotalAtenciones}
                          </span>
                        </td>
                        <td className="p-4">
                           <div className="flex flex-col gap-1.5 max-h-[100px] overflow-y-auto custom-scroll pr-2">
                             <div className="flex items-start gap-1">
                               <Stethoscope className="w-3 h-3 mt-0.5 text-blue-500 flex-shrink-0"/>
                               <span className="font-mono text-xs text-slate-600 dark:text-slate-300 break-all leading-tight">
                                 {item.ListaCUPS.map((cup, idx) => (
                                   <span key={idx}>{idx > 0 && " | "}{cup}</span>
                                 ))}
                               </span>
                             </div>
                             <div className="flex items-start gap-1">
                               <Calendar className="w-3 h-3 mt-0.5 text-emerald-500 flex-shrink-0"/>
                               <span className="font-mono text-[10px] text-slate-500 dark:text-slate-400 leading-tight">
                                  {item.ListaFechas.map((date, idx) => (
                                   <span key={idx}>{idx > 0 && " | "}{date}</span>
                                 ))}
                               </span>
                             </div>
                           </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              
              {/* Pagination Controls */}
              <div className="p-3 border-t border-slate-200 dark:border-slate-800/50 bg-slate-50/50 dark:bg-slate-900/30 flex justify-between items-center flex-shrink-0">
                <button 
                  onClick={() => setPagePat(p => Math.max(1, p - 1))}
                  disabled={pagePat === 1}
                  className="p-2 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed text-slate-600 dark:text-slate-400 transition-colors"
                >
                  <ChevronLeft className="h-5 w-5" />
                </button>
                <span className="text-sm text-slate-600 dark:text-slate-400 font-medium">
                  Página {pagePat} de {totalPagesPat}
                </span>
                <button 
                  onClick={() => setPagePat(p => Math.min(totalPagesPat, p + 1))}
                  disabled={pagePat === totalPagesPat}
                  className="p-2 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed text-slate-600 dark:text-slate-400 transition-colors"
                >
                  <ChevronRight className="h-5 w-5" />
                </button>
              </div>
            </div>

            {/* Ranking CUPS */}
            <div className="2xl:col-span-2 glass-panel rounded-2xl overflow-hidden shadow-2xl flex flex-col h-[650px]">
              <div className="p-5 border-b border-slate-200 dark:border-slate-800/50 bg-slate-50/50 dark:bg-slate-900/30 flex justify-between items-center flex-shrink-0">
                 <h3 className="text-slate-800 dark:text-slate-100 font-bold text-base flex items-center gap-2">
                  <div className="p-1.5 bg-purple-500/10 rounded-lg">
                    <TrendingUp className="h-5 w-5 text-purple-500 dark:text-purple-400" />
                  </div>
                  Ranking CUPS
                </h3>
                <div className="flex items-center gap-3">
                  <span className="text-xs font-mono text-slate-500 bg-slate-100 dark:bg-slate-900 px-2 py-1 rounded">Total: {rankingCUPS.length}</span>
                   <button 
                    onClick={handleExportRankingCUPS}
                    className="p-1.5 rounded-lg bg-emerald-100 dark:bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-200 dark:hover:bg-emerald-500/20 transition-all border border-emerald-200 dark:border-emerald-500/20 shadow-sm"
                    title="Descargar Ranking CUPS"
                  >
                    <Download className="h-4 w-4" />
                  </button>
                </div>
              </div>
              <div className="overflow-auto custom-scroll p-0 flex-1">
                <table className="w-full text-left text-sm text-slate-600 dark:text-slate-300">
                  <thead className="bg-slate-100/90 dark:bg-slate-950/80 text-slate-500 dark:text-slate-400 text-xs uppercase tracking-wider sticky top-0 z-10 backdrop-blur-sm">
                    <tr>
                      <th className="p-4 w-12 text-center">#</th>
                      <th className="p-4 w-32">Código</th>
                      <th className="p-4">Nombre Procedimiento</th>
                      <th className="p-4">Tipo Servicio</th>
                      <th className="p-4 text-right">Cantidad</th>
                      <th className="p-4 text-right">Top Paciente (ID y Fechas)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800/50">
                    {currentCupData.map((item, i) => (
                      <tr key={i} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors">
                        <td className="p-4 text-center text-slate-500 dark:text-slate-600">{(pageCup - 1) * ITEMS_PER_PAGE + i + 1}</td>
                        <td className="p-4 font-mono text-purple-600 dark:text-purple-300">{item.CUPS}</td>
                        <td className="p-4 text-slate-700 dark:text-slate-300 truncate max-w-[200px]" title={item.Nombre}>{item.Nombre}</td>
                        <td className="p-4 text-slate-500 dark:text-slate-400 text-xs truncate max-w-[150px]" title={item.TipoSer}>{item.TipoSer}</td>
                        <td className="p-4 text-right font-bold text-slate-900 dark:text-white">{item.Cantidad}</td>
                        <td className="p-4 text-right">
                           <div className="flex flex-col items-end">
                             <div className="font-mono text-slate-700 dark:text-slate-300 font-medium">{item.PacienteTop || "-"}</div>
                             {item.PacienteTop_Cant > 0 && <div className="text-slate-500 dark:text-slate-500 text-xs mb-1">({item.PacienteTop_Cant} atenciones)</div>}
                             {item.PacienteTop_Fechas && (
                               <div className="text-[10px] text-slate-400 dark:text-slate-500 font-mono max-w-[120px] text-right leading-tight">
                                 {item.PacienteTop_Fechas}
                               </div>
                             )}
                           </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              
              {/* Pagination Controls */}
              <div className="p-3 border-t border-slate-200 dark:border-slate-800/50 bg-slate-50/50 dark:bg-slate-900/30 flex justify-between items-center flex-shrink-0">
                <button 
                  onClick={() => setPageCup(p => Math.max(1, p - 1))}
                  disabled={pageCup === 1}
                  className="p-2 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed text-slate-600 dark:text-slate-400 transition-colors"
                >
                  <ChevronLeft className="h-5 w-5" />
                </button>
                <span className="text-sm text-slate-600 dark:text-slate-400 font-medium">
                  Página {pageCup} de {totalPagesCup}
                </span>
                <button 
                  onClick={() => setPageCup(p => Math.min(totalPagesCup, p + 1))}
                  disabled={pageCup === totalPagesCup}
                  className="p-2 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed text-slate-600 dark:text-slate-400 transition-colors"
                >
                  <ChevronRight className="h-5 w-5" />
                </button>
              </div>
            </div>

          </div>
        )}

        {/* --- Raw RIPS Detail Table --- */}
        {registros.length > 0 && (
          <div className="glass-panel rounded-2xl overflow-hidden shadow-xl flex flex-col mt-8 animate-in fade-in slide-in-from-bottom-8 duration-1000">
             <div className="p-5 border-b border-slate-200 dark:border-slate-800/50 bg-slate-50/50 dark:bg-slate-900/30 flex flex-col md:flex-row justify-between items-center gap-4">
                <h3 className="text-slate-800 dark:text-slate-100 font-bold text-base flex items-center gap-2">
                  <div className="p-1.5 bg-blue-500/10 rounded-lg">
                    <FileText className="h-5 w-5 text-blue-500 dark:text-blue-400" />
                  </div>
                  Detalle General de RIPS Cargados
                </h3>
                
                <div className="relative w-full md:w-96">
                   <div className="absolute inset-y-0 left-0 flex items-center pl-3 pointer-events-none">
                      <Search className="w-4 h-4 text-slate-400" />
                   </div>
                   <input 
                      type="text"
                      placeholder="Buscar por CUPS, Nombre, Tipo Servicio..."
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      className="block w-full p-2 pl-10 text-sm text-slate-900 border border-slate-300 rounded-lg bg-slate-50 focus:ring-blue-500 focus:border-blue-500 dark:bg-slate-800 dark:border-slate-600 dark:placeholder-slate-400 dark:text-white dark:focus:ring-blue-500 dark:focus:border-blue-500 transition-all"
                   />
                </div>
             </div>

             <div className="overflow-x-auto custom-scroll">
               <table className="w-full text-left text-sm text-slate-600 dark:text-slate-300">
                  <thead className="bg-slate-100/90 dark:bg-slate-950/80 text-slate-500 dark:text-slate-400 text-xs uppercase tracking-wider">
                     <tr>
                        <th className="p-4 font-semibold w-16 text-center">#</th>
                        <th className="p-4 font-semibold w-32">Fecha</th>
                        <th className="p-4 font-semibold w-32">Paciente</th>
                        <th className="p-4 font-semibold w-32">Código CUPS</th>
                        <th className="p-4 font-semibold">Nombre Procedimiento</th>
                        <th className="p-4 font-semibold">Tipo Servicio</th>
                     </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800/50">
                     {currentRipsData.map((r, idx) => (
                        <tr key={idx} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors">
                           <td className="p-4 text-center text-slate-400 text-xs">
                             {(pageRips - 1) * ITEMS_PER_PAGE + idx + 1}
                           </td>
                           <td className="p-4 font-mono text-slate-600 dark:text-slate-400">{r.fecha}</td>
                           <td className="p-4 font-mono font-medium text-orange-600 dark:text-orange-300">{r.paciente}</td>
                           <td className="p-4 font-mono text-purple-600 dark:text-purple-300">{r.cups}</td>
                           <td className="p-4 truncate max-w-[250px]" title={r.nombre}>{r.nombre}</td>
                           <td className="p-4 text-xs">
                              <span className={`px-2 py-1 rounded-md border font-medium ${getTipoBadgeClass(r.tipo)}`}>
                                {r.tipo}
                              </span>
                           </td>
                        </tr>
                     ))}
                     {currentRipsData.length === 0 && (
                        <tr>
                           <td colSpan={6} className="p-8 text-center text-slate-500">
                              No se encontraron registros que coincidan con la búsqueda.
                           </td>
                        </tr>
                     )}
                  </tbody>
               </table>
             </div>

             {/* Pagination for Rips Table */}
             <div className="p-3 border-t border-slate-200 dark:border-slate-800/50 bg-slate-50/50 dark:bg-slate-900/30 flex justify-between items-center">
                <button 
                  onClick={() => setPageRips(p => Math.max(1, p - 1))}
                  disabled={pageRips === 1}
                  className="p-2 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed text-slate-600 dark:text-slate-400 transition-colors"
                >
                  <ChevronLeft className="h-5 w-5" />
                </button>
                <span className="text-sm text-slate-600 dark:text-slate-400 font-medium">
                  Página {pageRips} de {totalPagesRips || 1}
                </span>
                <button 
                  onClick={() => setPageRips(p => Math.min(totalPagesRips, p + 1))}
                  disabled={pageRips === totalPagesRips || totalPagesRips === 0}
                  className="p-2 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed text-slate-600 dark:text-slate-400 transition-colors"
                >
                  <ChevronRight className="h-5 w-5" />
                </button>
             </div>
          </div>
        )}

        </>);
        })()}

        {/* ===== DASHBOARD ESPECIALIDADES TAB (removed) ===== */}
        {false && (() => {
          const prestadoresEsp = prestadores.filter(p => p.tipoContrato === 'ESPECIALIDADES');
          return (<>

        {/* --- Prestador Detectado Banner --- */}
        {(() => {
          const dp = detectedPrestadorId ? prestadoresEsp.find(p => p.id === detectedPrestadorId) : null;
          if (!dp) return null;
          return (
            <div className="glass-panel rounded-2xl px-5 py-3 flex flex-wrap items-center justify-between gap-3 border-l-4 border-purple-500 shadow-lg animate-in fade-in slide-in-from-top-2 duration-300">
              <div className="flex items-center gap-3 flex-wrap">
                <div className="p-2 bg-purple-100 dark:bg-purple-500/20 rounded-lg">
                  <Building2 className="h-4 w-4 text-purple-600 dark:text-purple-400" />
                </div>
                <div>
                  <p className="text-[10px] font-semibold text-purple-500 dark:text-purple-400 uppercase tracking-wider">Prestador detectado en RIPS</p>
                  <p className="text-sm font-bold text-slate-800 dark:text-white leading-tight">{dp.nombre}</p>
                </div>
                <div className="flex flex-wrap gap-3 text-xs text-slate-500 dark:text-slate-400 ml-1">
                  {dp.nit && <span className="bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded font-mono">NIT: {dp.nit}</span>}
                  {dp.contrato && <span className="bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded">📋 {dp.contrato}</span>}
                  {dp.municipio && <span className="bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded">📍 {[dp.departamento, dp.municipio].filter(Boolean).join(', ')}</span>}
                </div>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => handleLoadPrestadorMetas(dp)}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-purple-600 hover:bg-purple-700 text-white rounded-lg text-xs font-medium transition-all shadow-sm"
                >
                  <TrendingUp className="h-3.5 w-3.5" /> Cargar Metas
                </button>
                <button
                  onClick={() => { handleGenerarActa(dp); }}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-medium transition-all shadow-sm"
                >
                  <ClipboardList className="h-3.5 w-3.5" /> Generar Acta
                </button>
                <button
                  onClick={() => setDetectedPrestadorId(null)}
                  className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
          );
        })()}

        {/* --- Top Control Panel --- */}
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">

          {/* ── Prestadores Especialidades Panel ── */}
          <section className="glass-panel rounded-2xl p-5 shadow-xl relative overflow-hidden">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-lg font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
                <Building2 className="h-5 w-5 text-purple-500 dark:text-purple-400" /> Prestadores - Especialidades
              </h2>
              {prestadoresEsp.length > 0 && (
                <button
                  onClick={() => { setActiveTab('mantenimiento'); setMaintTab('prestadores'); }}
                  className="text-xs text-purple-500 hover:text-purple-700 dark:text-purple-400 dark:hover:text-purple-200 transition-colors"
                >
                  Gestionar →
                </button>
              )}
            </div>

            {prestadoresEsp.length > 0 && (
              <div className="relative mb-3">
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
                <input
                  type="text"
                  placeholder="Buscar por contrato o nombre..."
                  value={searchPrestador}
                  onChange={e => setSearchPrestador(e.target.value)}
                  className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg outline-none focus:ring-2 focus:ring-purple-500/30"
                />
              </div>
            )}

            {prestadoresEsp.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-10 gap-3 text-center">
                <Building2 className="h-10 w-10 text-slate-300 dark:text-slate-700" />
                <p className="text-sm text-slate-500 dark:text-slate-400">No hay prestadores de Especialidades configurados</p>
                <button
                  onClick={() => { setActiveTab('mantenimiento'); setMaintTab('prestadores'); }}
                  className="text-xs px-3 py-1.5 bg-purple-600 hover:bg-purple-700 text-white rounded-lg transition-colors"
                >
                  + Agregar prestador
                </button>
              </div>
            ) : (
              <div className="space-y-2 max-h-[480px] overflow-y-auto custom-scroll pr-1">
                {prestadoresEsp.filter(p => {
                  if (!searchPrestador.trim()) return true;
                  const q = searchPrestador.toLowerCase();
                  return p.nombre.toLowerCase().includes(q) || p.contrato.toLowerCase().includes(q);
                }).map(p => {
                  const pActas = [...new Map<string, Acta>(actas.filter(a => a.prestadorId === p.id || (a.nit && a.nit === p.nit && a.contrato === p.contrato)).map(a => [a.id, a] as [string, Acta])).values()];
                  const isSelected = selectedDashPrestador === p.id;
                  return (
                    <div key={p.id}
                      className={`rounded-xl border transition-all cursor-pointer ${isSelected
                        ? 'border-purple-500/60 bg-purple-50/60 dark:bg-purple-500/10'
                        : 'border-slate-200 dark:border-slate-700/60 hover:border-purple-300 dark:hover:border-purple-500/40 bg-slate-50/50 dark:bg-slate-800/30'}`}
                      onClick={() => setSelectedDashPrestador(isSelected ? null : p.id)}
                    >
                      <div className="flex items-center justify-between px-3 py-2.5">
                        <div>
                          <div className="font-semibold text-sm text-slate-800 dark:text-slate-100">{p.nombre}</div>
                          <div className="flex gap-2 mt-0.5 flex-wrap">
                            <span className="text-[10px] text-slate-400 font-mono">NIT: {p.nit}</span>
                            {p.contrato && <span className="text-[10px] text-slate-400">📋 {p.contrato}</span>}
                            {p.regimen && (
                              <span className={`text-[10px] font-bold ${p.regimen === 'CONTRIBUTIVO' ? 'text-orange-500' : 'text-emerald-500'}`}>
                                {p.regimen}
                              </span>
                            )}
                            {p.municipio && <span className="text-[10px] text-slate-400">📍 {p.municipio}</span>}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${pActas.length > 0 ? 'bg-purple-100 dark:bg-purple-500/20 text-purple-600 dark:text-purple-300' : 'bg-slate-100 dark:bg-slate-800 text-slate-400'}`}>
                            {pActas.length} acta{pActas.length !== 1 ? 's' : ''}
                          </span>
                          <span className={`text-slate-400 text-xs transition-transform ${isSelected ? 'rotate-180' : ''}`}>▾</span>
                        </div>
                      </div>

                      {/* Expanded: actas history + actions */}
                      {isSelected && (
                        <div className="border-t border-slate-200 dark:border-slate-700 px-3 py-2 space-y-2">
                          {pActas.length === 0 ? (
                            <p className="text-[11px] text-slate-400 italic">Sin actas generadas aún.</p>
                          ) : (
                            <div className="space-y-1">
                              {pActas.map(a => {
                                const cumpl = pctCumplimientoActa(a); // mismo cálculo del acta impresa
                                const color = cumpl >= 100 ? '#16a34a' : cumpl >= 80 ? '#ca8a04' : '#dc2626';
                                return (
                                  <div key={a.id} className="flex items-center justify-between bg-white dark:bg-slate-900/60 rounded-lg px-2.5 py-1.5 border border-slate-100 dark:border-slate-800">
                                    <div>
                                      <span className="text-[11px] font-mono font-bold text-purple-600 dark:text-purple-400">{a.numero}</span>
                                      <span className="text-[10px] text-slate-400 ml-2">{a.periodoEvaluado}</span>
                                    </div>
                                    <div className="flex items-center gap-2">
                                      <span className="text-[11px] font-bold" style={{ color }}>{cumpl}%</span>
                                      <button
                                        onClick={e => { e.stopPropagation(); setInlineActa(sanitizeActaServicios({ ...a })); setActiveTab('actas'); }}
                                        className="text-[10px] px-2 py-0.5 bg-slate-100 dark:bg-slate-800 hover:bg-purple-100 dark:hover:bg-purple-500/20 text-slate-500 dark:text-slate-400 hover:text-purple-600 dark:hover:text-purple-300 rounded transition-colors"
                                      >
                                        Ver
                                      </button>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                          <div className="flex gap-2 pt-1">
                            <button
                              onClick={e => { e.stopPropagation(); handleGenerarActa(p); }}
                              className="flex-1 text-xs py-1.5 bg-purple-600 hover:bg-purple-700 text-white rounded-lg transition-colors font-medium"
                            >
                              + Nueva Acta
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Upload Panel (same as Asistencial) */}
          <section className="glass-panel rounded-2xl p-6 shadow-xl flex flex-col relative overflow-hidden transition-all">
            <div className="absolute top-0 left-0 w-32 h-32 bg-purple-500/5 rounded-full blur-3xl -z-10"></div>
            <h2 className="text-lg font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2 mb-5">
              <Database className="h-5 w-5 text-purple-500 dark:text-purple-400" /> Dashboard - Especialidades
            </h2>
            <p className="text-sm text-slate-500 dark:text-slate-400">Selecciona un prestador de especialidades del panel izquierdo para ver sus métricas.</p>
          </section>
        </div>

        </>);
        })()}

        {/* ===== MANTENIMIENTO TAB ===== */}
        {activeTab === 'mantenimiento' && (
          <div className="space-y-6 animate-in fade-in duration-300">

            {/* Sub-tabs */}
            <div className="flex flex-wrap gap-2">
              {([
                { key: 'prestadores', label: 'Prestadores',         icon: <Building2 className="h-4 w-4" />,   show: hasPerm('prestadores') },
                { key: 'cups',        label: 'CUPS Personalizados', icon: <FileJson className="h-4 w-4" />,    show: hasPerm('mantenimiento') },
                { key: 'servicios',   label: 'Tipos de Servicio',   icon: <Stethoscope className="h-4 w-4" />, show: hasPerm('mantenimiento') },
                { key: 'usuarios',    label: 'Usuarios',            icon: <Users className="h-4 w-4" />,       show: hasPerm('usuarios') },
                { key: 'monitor',     label: 'Monitor',             icon: <Activity className="h-4 w-4" />,    show: isSuperAdmin },
              ] as { key: 'prestadores'|'cups'|'servicios'|'usuarios'|'monitor', label: string, icon: React.ReactNode, show: boolean }[])
              .filter(t => t.show)
              .map(({ key, label, icon }) => (
                <button
                  key={key}
                  onClick={() => setMaintTab(key)}
                  className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium transition-all shadow-sm ${
                    maintTab === key
                      ? 'bg-indigo-600 text-white shadow-indigo-500/20'
                      : 'glass-panel text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {icon} {label}
                </button>
              ))}
            </div>

            {/* --- PRESTADORES --- */}
            {maintTab === 'prestadores' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="text-xl font-bold text-slate-800 dark:text-white flex items-center gap-2">
                    <Building2 className="h-5 w-5 text-indigo-500" /> Prestadores de Servicio
                  </h2>
                  <div className="flex gap-2 flex-wrap">
                    <button
                      onClick={() => setShowRegimenes(true)}
                      className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-all border ${revisionRegimenes.faltantes.length > 0
                        ? 'bg-amber-50 dark:bg-amber-500/10 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-500/40 hover:bg-amber-100'
                        : 'glass-panel text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'}`}
                      title="Revisar que cada contrato tenga su registro Subsidiado y su registro Contributivo"
                    >
                      <ShieldCheck className="h-4 w-4" /> Validar regímenes
                      {revisionRegimenes.faltantes.length > 0 && (
                        <span className="text-[11px] font-bold px-1.5 py-0.5 rounded-full bg-amber-500 text-white">{revisionRegimenes.faltantes.length}</span>
                      )}
                    </button>
                    <label className="flex items-center gap-2 px-3 py-2 glass-panel text-slate-600 dark:text-slate-300 rounded-lg text-sm font-medium cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800 transition-all border border-slate-200 dark:border-slate-700">
                      <input type="file" accept=".json" className="hidden" onChange={handleImportConfig} />
                      <Upload className="h-4 w-4" /> Importar JSON
                    </label>
                    <button
                      onClick={handleExportConfig}
                      disabled={prestadores.length === 0}
                      className="flex items-center gap-2 px-3 py-2 glass-panel text-slate-600 dark:text-slate-300 rounded-lg text-sm font-medium hover:bg-slate-100 dark:hover:bg-slate-800 transition-all border border-slate-200 dark:border-slate-700 disabled:opacity-40"
                    >
                      <Download className="h-4 w-4" /> Exportar JSON
                    </button>
                    <button
                      onClick={() => {
                        setPrestForm({ nombre: '', nit: '', departamento: '', municipio: '', contrato: '', vigencia: '', regimen: 'SUBSIDIADO', tipoContrato: 'ASISTENCIAL', metas: TIPOS_ASISTENCIAL.map(t => ({ type: t, monthlyGoal: 0, active: true })) });
                        setEditPrest(null);
                        setShowPrestForm(true);
                      }}
                      className="flex items-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm font-medium transition-all shadow-md shadow-indigo-500/20"
                    >
                      <Plus className="h-4 w-4" /> Nuevo Prestador
                    </button>
                  </div>
                </div>

                {revisionRegimenes.faltantes.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/10 px-4 py-2.5">
                    <p className="text-sm text-amber-800 dark:text-amber-300">
                      <strong>{revisionRegimenes.faltantes.length}</strong> contrato{revisionRegimenes.faltantes.length !== 1 ? 's' : ''} sin sus dos regímenes
                      ({revisionRegimenes.faltantes.filter(f => f.regimen === 'SUBSIDIADO').length} sin Subsidiado, {revisionRegimenes.faltantes.filter(f => f.regimen === 'CONTRIBUTIVO').length} sin Contributivo).
                      Cada régimen es un registro aparte con sus propias metas.
                    </p>
                    <button onClick={() => setShowRegimenes(true)} className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white">Revisar y crear</button>
                  </div>
                )}

                {/* Search bar */}
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
                  <input
                    type="text"
                    placeholder="Buscar por nombre, NIT o contrato…"
                    value={maintPrestQ}
                    onChange={e => setMaintPrestQ(e.target.value)}
                    className="w-full pl-9 pr-9 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500 shadow-sm"
                  />
                  {maintPrestQ && (
                    <button onClick={() => setMaintPrestQ('')} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 text-lg leading-none">×</button>
                  )}
                </div>

                {prestadores.length === 0 ? (
                  <div className="glass-panel rounded-2xl p-10 flex flex-col items-center justify-center text-center gap-4 border-2 border-dashed border-slate-300 dark:border-slate-700">
                    <Building2 className="h-12 w-12 text-slate-400 dark:text-slate-600" />
                    <div>
                      <p className="font-bold text-slate-600 dark:text-slate-300">No hay prestadores registrados</p>
                      <p className="text-sm text-slate-400 mt-1">Crea el primero o importa desde un archivo JSON</p>
                    </div>
                  </div>
                ) : (() => {
                  // Group prestadores by NIT
                  const q = maintPrestQ.toLowerCase().trim();
                  const visiblePrestadores = q
                    ? prestadores.filter(p =>
                        p.nombre.toLowerCase().includes(q) ||
                        p.nit.toLowerCase().includes(q) ||
                        p.contrato.toLowerCase().includes(q)
                      )
                    : prestadores;
                  const groups: Record<string, Prestador[]> = {};
                  visiblePrestadores.forEach(p => { (groups[p.nit] = groups[p.nit] || []).push(p); });
                  if (Object.keys(groups).length === 0) return (
                    <div className="glass-panel rounded-2xl p-10 flex flex-col items-center justify-center text-center gap-3 border-2 border-dashed border-slate-300 dark:border-slate-700">
                      <Search className="h-10 w-10 text-slate-300 dark:text-slate-700" />
                      <p className="font-semibold text-slate-500">Sin resultados para "<span className="text-slate-700 dark:text-slate-300">{maintPrestQ}</span>"</p>
                      <button onClick={() => setMaintPrestQ('')} className="text-xs text-indigo-500 hover:underline">Limpiar búsqueda</button>
                    </div>
                  );
                  return (
                    <div className="space-y-3">
                      {Object.entries(groups).map(([nit, grupo]) => {
                        const rep = grupo[0];
                        const isOpen = expandedNits.has(nit);
                        const toggleOpen = () => setExpandedNits(prev => {
                          const next = new Set(prev);
                          if (next.has(nit)) next.delete(nit); else next.add(nit);
                          return next;
                        });
                        // Actas del grupo: cada una en el registro de SU contrato y régimen
                        const { delGrupo: allActas, porDestino: actasDeRegistro, huerfanas: huerfanasM } = repartirActasGrupo(grupo, actas);
                        // Cada acta va al panel de SU régimen (no al del registro al que quedó ligada)
                        const regDeActa = (a: Acta) => {
                          const p = grupo.find(pp => pp.id === a.prestadorId || (a.nit === pp.nit && a.contrato === pp.contrato));
                          return regimenDe(a.regimen ? a : p);
                        };
                        const subActas = allActas.filter(a => regDeActa(a) !== 'CONTRIBUTIVO');
                        const contActas = allActas.filter(a => regDeActa(a) === 'CONTRIBUTIVO');
                        const totalActas = allActas.length;
                        // Contratos del grupo a los que les falta un régimen + actas sin registro de su régimen
                        const grupoIdsM = new Set(grupo.map(p => p.id));
                        const faltaM = revisionRegimenes.faltantes.filter(f => f.base && grupoIdsM.has(f.base.id));
                        const actasDeFalta = (f: FaltanteRegimen) => huerfanasM.find(h => revisionRegimenes.claveDe(f.nit, h.contrato, h.regimen) === f.clave)?.actas || [];
                        const huerfanasSueltas = huerfanasM.filter(h => !faltaM.some(f => revisionRegimenes.claveDe(f.nit, h.contrato, h.regimen) === f.clave));

                        const miniCard = (acta: Acta) => {
                          const cumpl = pctCumplimientoActa(acta); // mismo cálculo del acta impresa
                          const hist = esActaHistorica(acta);
                          const badgeColor = hist ? 'bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700' : cumpl >= 100 ? 'bg-green-100 dark:bg-green-500/15 text-green-700 dark:text-green-400 border-green-200 dark:border-green-500/20' : cumpl >= 80 ? 'bg-amber-100 dark:bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-200 dark:border-amber-500/20' : 'bg-red-50 dark:bg-red-500/10 text-red-600 dark:text-red-400 border-red-200 dark:border-red-500/20';
                          return (
                            <div key={acta.id} className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 ${badgeColor} cursor-pointer hover:opacity-80 transition-opacity`} onClick={() => handleEditActa(acta)}>
                              <div className="min-w-0">
                                <p className="text-[11px] font-mono font-bold truncate">{acta.numero}</p>
                                <p className="text-[10px] opacity-70 truncate">{acta.periodoEvaluado}</p>
                              </div>
                              {hist
                                ? <span className="text-[10px] italic shrink-0" title="Registrado desde la hoja de seguimiento: evaluado fuera de la app">Histórico</span>
                                : <span className="text-sm font-black shrink-0">{cumpl}%</span>}
                            </div>
                          );
                        };
                        const chipActaContrato = (acta: Acta) => {
                          const cumpl = pctCumplimientoActa(acta); // mismo cálculo del acta impresa
                          const badgeColor = cumpl >= 100 ? 'bg-green-100 dark:bg-green-500/15 text-green-700 dark:text-green-400' : cumpl >= 80 ? 'bg-amber-100 dark:bg-amber-500/15 text-amber-700 dark:text-amber-400' : 'bg-red-100 dark:bg-red-500/15 text-red-600 dark:text-red-400';
                          return (
                            <div key={acta.id} className="flex items-center gap-1.5 bg-white dark:bg-slate-900/50 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1">
                              <span className="text-[11px] font-mono font-semibold text-indigo-600 dark:text-indigo-400">{acta.numero}</span>
                              <span className="text-[10px] text-slate-400 hidden sm:inline">{acta.periodoEvaluado}</span>
                              {esActaHistorica(acta)
                                ? <span className="text-[10px] italic text-slate-500" title="Registrado desde la hoja de seguimiento: evaluado fuera de la app">Histórico</span>
                                : <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${badgeColor}`}>{cumpl}%</span>}
                              <button onClick={() => handleEditActa(acta)} className="p-0.5 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors text-slate-400" title="Ver/Editar"><Pencil className="h-3 w-3" /></button>
                              <button onClick={() => handleDeleteActa(acta.id)} className="p-0.5 hover:text-red-500 transition-colors text-slate-400" title="Eliminar"><Trash2 className="h-3 w-3" /></button>
                            </div>
                          );
                        };
                        // Fila punteada: el régimen que le falta a un contrato, con sus actas y el botón para crearlo
                        const filaFaltaRegimen = (f: FaltanteRegimen, lista: Acta[]) => {
                          const esC = f.regimen === 'CONTRIBUTIVO';
                          const problema = problemaFaltante(f);
                          return (
                            <div key={`falta-${f.clave}`} className="px-5 py-3 bg-amber-50/60 dark:bg-amber-500/5">
                              <div className="flex items-start justify-between gap-3">
                                <div className="flex flex-wrap items-center gap-2 min-w-0">
                                  <span className={`font-mono text-sm font-semibold px-2 py-0.5 rounded-lg border border-dashed ${esC ? 'border-orange-300 dark:border-orange-500/40' : 'border-emerald-300 dark:border-emerald-500/40'} text-slate-600 dark:text-slate-300`}>📋 {f.contrato || 'sin contrato'}</span>
                                  <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full border border-dashed ${esC ? 'border-orange-300 text-orange-600 dark:text-orange-400' : 'border-emerald-300 text-emerald-700 dark:text-emerald-400'}`}>{f.regimen}</span>
                                  <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-400">{f.base ? '⚠ falta este régimen' : '⚠ sin registro en la app'}</span>
                                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                                    {problema ? problema : f.propuesta.fuente ? `metas desde ${f.propuesta.fuente}` : 'sin actas: metas en 0 para digitar'}
                                  </span>
                                </div>
                                {isAdmin && !problema && (
                                  <button onClick={() => abrirCrearRegimen(f)}
                                    className="text-[11px] flex items-center gap-1 px-2.5 py-1 bg-amber-500 hover:bg-amber-600 text-white rounded-lg font-medium transition-colors whitespace-nowrap shrink-0"
                                    title="Abre el formulario con los datos del contrato y este régimen; revise las metas y guarde">
                                    <Plus className="h-3 w-3" /> Crear {esC ? 'Contributivo' : 'Subsidiado'}
                                  </button>
                                )}
                              </div>
                              {lista.length > 0 && (
                                <div className="mt-2 flex flex-wrap gap-1.5">{lista.map(acta => chipActaContrato(acta))}</div>
                              )}
                            </div>
                          );
                        };

                        return (
                          <div key={nit} className="glass-panel rounded-2xl shadow-md overflow-hidden">
                            {/* Clickable header */}
                            <button
                              onClick={toggleOpen}
                              className="w-full flex items-center justify-between px-5 py-4 bg-slate-50/60 dark:bg-slate-800/40 hover:bg-slate-100/60 dark:hover:bg-slate-800/60 transition-colors text-left"
                            >
                              <div className="min-w-0">
                                <h3 className="font-bold text-slate-800 dark:text-white text-base leading-tight truncate">{rep.nombre}</h3>
                                <div className="flex flex-wrap gap-3 mt-1 text-xs text-slate-500 dark:text-slate-400">
                                  <span className="font-mono">NIT: {nit}</span>
                                  {(rep.departamento || rep.municipio) && (
                                    <span>📍 {[rep.departamento, rep.municipio].filter(Boolean).join(', ')}</span>
                                  )}
                                </div>
                              </div>
                              <div className="flex items-center gap-2 shrink-0 ml-3">
                                {subActas.length > 0 && (
                                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300">
                                    S: {subActas.length}
                                  </span>
                                )}
                                {contActas.length > 0 && (
                                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-orange-100 dark:bg-orange-500/20 text-orange-600 dark:text-orange-300">
                                    C: {contActas.length}
                                  </span>
                                )}
                                {faltaM.length > 0 && (
                                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-500/20 text-amber-700 dark:text-amber-300"
                                    title={faltaM.map(f => `${f.contrato}: falta ${f.regimen.toLowerCase()}`).join('\n')}>
                                    ⚠ falta {[...new Set(faltaM.map(f => f.regimen === 'CONTRIBUTIVO' ? 'C' : 'S'))].join('/')}
                                  </span>
                                )}
                                <span className={`text-[11px] font-semibold px-2.5 py-1 rounded-full ${totalActas > 0 ? 'bg-indigo-100 dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300' : 'bg-slate-100 dark:bg-slate-700 text-slate-400'}`}>
                                  {totalActas} acta{totalActas !== 1 ? 's' : ''}
                                </span>
                                {isAdmin && (
                                  <span
                                    role="button"
                                    onClick={e => { e.stopPropagation(); setPrestForm({ nombre: rep.nombre, nit: rep.nit, departamento: rep.departamento, municipio: rep.municipio, contrato: '', vigencia: '', regimen: 'SUBSIDIADO', tipoContrato: 'ASISTENCIAL', metas: TIPOS_ASISTENCIAL.map(t => ({ type: t, monthlyGoal: 0, active: true })) }); setEditPrest(null); setShowPrestForm(true); }}
                                    className="text-[11px] flex items-center gap-1 px-2.5 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg transition-colors font-medium"
                                  >
                                    <Plus className="h-3 w-3" /> Contrato
                                  </span>
                                )}
                                {isOpen ? <ChevronLeft className="h-4 w-4 text-slate-400 rotate-90" /> : <ChevronRight className="h-4 w-4 text-slate-400" />}
                              </div>
                            </button>

                            {/* Drawer content */}
                            {isOpen && (
                              <div>
                                {/* Mini vista actas por régimen */}
                                {totalActas > 0 && (
                                  <div className="grid grid-cols-2 gap-0 border-b border-slate-200 dark:border-slate-700/60">
                                    {/* SUBSIDIADO */}
                                    <div className="p-4 border-r border-slate-200 dark:border-slate-700/60">
                                      <div className="flex items-center gap-2 mb-3">
                                        <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300">Subsidiado</span>
                                        <span className="text-[10px] text-slate-400">{subActas.length} actas</span>
                                      </div>
                                      {subActas.length > 0 ? (
                                        <div className="space-y-1.5">
                                          {subActas.map(a => miniCard(a))}
                                        </div>
                                      ) : (
                                        <p className="text-[11px] text-slate-400 italic">Sin actas</p>
                                      )}
                                    </div>
                                    {/* CONTRIBUTIVO */}
                                    <div className="p-4">
                                      <div className="flex items-center gap-2 mb-3">
                                        <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-orange-100 dark:bg-orange-500/20 text-orange-600 dark:text-orange-300">Contributivo</span>
                                        <span className="text-[10px] text-slate-400">{contActas.length} actas</span>
                                      </div>
                                      {contActas.length > 0 ? (
                                        <div className="space-y-1.5">
                                          {contActas.map(a => miniCard(a))}
                                        </div>
                                      ) : (
                                        <p className="text-[11px] text-slate-400 italic">Sin actas</p>
                                      )}
                                    </div>
                                  </div>
                                )}

                                {/* Contratos del grupo: cada registro con las actas de SU régimen; debajo, el régimen que le falte */}
                                <div className="divide-y divide-slate-100 dark:divide-slate-700/50">
                                  {grupo.map(p => {
                                    const pActas = actasDeRegistro[p.id] || [];
                                    const faltaDeP = faltaM.filter(f => f.base?.id === p.id);
                                    const sinMetas = metasEnCero(p);
                                    return (
                                      <React.Fragment key={p.id}>
                                      <div className="px-5 py-3 hover:bg-slate-50/60 dark:hover:bg-slate-800/30 transition-colors">
                                        <div className="flex items-start justify-between gap-3">
                                          <div className="flex flex-wrap items-center gap-2 min-w-0">
                                            {p.contrato
                                              ? <span className="font-mono text-sm font-semibold text-slate-700 dark:text-slate-200">📋 {p.contrato}</span>
                                              : <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-red-50 text-red-600 dark:bg-red-500/10 dark:text-red-400 border border-red-200 dark:border-red-500/30">sin número de contrato</span>}
                                            <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${regimenDe(p) === 'CONTRIBUTIVO' ? 'bg-orange-100 dark:bg-orange-500/15 text-orange-600 dark:text-orange-400' : 'bg-emerald-100 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'}`}>
                                              {p.regimen || 'SUBSIDIADO'}
                                            </span>
                                            {sinMetas
                                              ? <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-500/20 text-amber-700 dark:text-amber-300" title="Todas las metas están en 0: edite el registro y digítelas antes de evaluar">⚠ sin metas</span>
                                              : <span className="text-[11px] text-slate-400 dark:text-slate-500">{p.metas.filter(m => m.monthlyGoal > 0).length} servicios</span>}
                                            {p.vigencia && <span className="text-[11px] text-slate-400">vigencia: {p.vigencia}</span>}
                                          </div>
                                          <div className="flex gap-1 shrink-0">
                                            <button onClick={() => handleLoadPrestadorMetas(p)} className="text-[11px] px-2.5 py-1 bg-indigo-50 dark:bg-indigo-500/10 hover:bg-indigo-100 dark:hover:bg-indigo-500/20 text-indigo-600 dark:text-indigo-400 rounded-lg font-medium transition-colors border border-indigo-200 dark:border-indigo-500/20">Cargar Metas</button>
                                            <button onClick={() => handleGenerarActa(p)} className="text-[11px] flex items-center gap-1 px-2.5 py-1 bg-emerald-50 dark:bg-emerald-500/10 hover:bg-emerald-100 dark:hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 rounded-lg font-medium transition-colors border border-emerald-200 dark:border-emerald-500/20"><ClipboardList className="h-3 w-3" /> Acta</button>
                                            {isAdmin && (<>
                                              <button onClick={() => abrirEditarPrestador(p)} className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400 transition-colors" title="Editar contrato"><Pencil className="h-3.5 w-3.5" /></button>
                                              <button onClick={() => handleDeletePrestador(p.id)} className="p-1.5 rounded-lg hover:bg-red-50 dark:hover:bg-red-500/10 text-slate-500 hover:text-red-500 transition-colors" title="Eliminar contrato"><Trash2 className="h-3.5 w-3.5" /></button>
                                            </>)}
                                          </div>
                                        </div>
                                        {pActas.length > 0 && (
                                          <div className="mt-2 flex flex-wrap gap-1.5">
                                            {pActas.map(acta => chipActaContrato(acta))}
                                          </div>
                                        )}
                                      </div>
                                      {faltaDeP.map(f => filaFaltaRegimen(f, actasDeFalta(f)))}
                                      </React.Fragment>
                                    );
                                  })}
                                  {huerfanasSueltas.map(h => {
                                    const f = revisionRegimenes.porClave[revisionRegimenes.claveDe(grupo[0].nit, h.contrato, h.regimen)] || {
                                      clave: revisionRegimenes.claveDe(grupo[0].nit, h.contrato, h.regimen), nit: grupo[0].nit, nombre: grupo[0].nombre,
                                      contrato: h.contrato, regimen: h.regimen, base: null, actas: h.actas,
                                      plantilla: { nombre: grupo[0].nombre, nit: grupo[0].nit, departamento: grupo[0].departamento, municipio: grupo[0].municipio, vigencia: grupo[0].vigencia || '', repLegalIPS: grupo[0].repLegalIPS || '' },
                                      propuesta: metasDesdeActas(h.actas, undefined, undefined),
                                    };
                                    return filaFaltaRegimen(f, h.actas);
                                  })}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}
              </div>
            )}

            {/* --- CUPS PERSONALIZADOS --- */}
            {maintTab === 'cups' && (
              <div className="space-y-4">
                <h2 className="text-xl font-bold text-slate-800 dark:text-white flex items-center gap-2">
                  <FileJson className="h-5 w-5 text-blue-500" /> CUPS Personalizados
                </h2>
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  Agrega o sobrescribe códigos CUPS (numéricos o alfanuméricos). Prioridad: <span className="font-semibold text-slate-600 dark:text-slate-300">Mapa predeterminado &gt; estos &gt; Maestro CUPS.</span>
                </p>

                <div className="glass-panel rounded-2xl p-5 shadow-lg">
                  <h3 className="text-sm font-semibold text-slate-700 dark:text-slate-300 mb-4">Agregar / Actualizar Código</h3>
                  <div className="flex flex-wrap gap-3 items-end">
                    <div className="flex flex-col gap-1">
                      <label className="text-xs text-slate-500 uppercase tracking-wide font-semibold">Código CUPS</label>
                      <input
                        type="text"
                        placeholder="ej. 601T01"
                        value={newCupsEntry.cups}
                        onChange={e => setNewCupsEntry(prev => ({ ...prev, cups: e.target.value.toUpperCase() }))}
                        className="w-36 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-sm font-mono focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500/50 outline-none"
                      />
                    </div>
                    <div className="flex flex-col gap-1 flex-1 min-w-[180px]">
                      <label className="text-xs text-slate-500 uppercase tracking-wide font-semibold">Nombre del Procedimiento</label>
                      <input
                        type="text"
                        placeholder="Nombre descriptivo (opcional)"
                        value={newCupsEntry.nombre}
                        onChange={e => setNewCupsEntry(prev => ({ ...prev, nombre: e.target.value }))}
                        className="w-full bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500/30 outline-none"
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <label className="text-xs text-slate-500 uppercase tracking-wide font-semibold">Tipo de Servicio</label>
                      <select
                        value={newCupsEntry.tipo}
                        onChange={e => setNewCupsEntry(prev => ({ ...prev, tipo: e.target.value }))}
                        className="bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500/30 outline-none min-w-[200px]"
                      >
                        <option value="">— Seleccionar tipo —</option>
                        {metas.map(m => <option key={m.type} value={m.type}>{m.type}</option>)}
                      </select>
                    </div>
                    <button
                      onClick={handleAddCustomCups}
                      disabled={!newCupsEntry.cups || !newCupsEntry.tipo}
                      className="flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-sm font-medium transition-all disabled:opacity-50 shadow-md shadow-blue-500/20"
                    >
                      <Plus className="h-4 w-4" /> Agregar
                    </button>
                  </div>
                </div>

                {customCupsList.length > 0 ? (
                  <div className="glass-panel rounded-2xl overflow-hidden shadow-lg">
                    <table className="w-full text-sm">
                      <thead className="bg-slate-100/80 dark:bg-slate-950/60 text-xs uppercase text-slate-500 dark:text-slate-400 tracking-wider">
                        <tr>
                          <th className="px-4 py-3 text-left">Código</th>
                          <th className="px-4 py-3 text-left">Nombre</th>
                          <th className="px-4 py-3 text-left">Tipo Servicio</th>
                          <th className="px-4 py-3 text-center w-24">Acciones</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                        {customCupsList.map(e => editingCups === e.cups ? (
                          <tr key={e.cups} className="bg-blue-50 dark:bg-blue-500/10">
                            <td className="px-4 py-2 font-mono text-blue-600 dark:text-blue-400 font-medium">{e.cups}</td>
                            <td className="px-4 py-2">
                              <input
                                type="text"
                                value={editCupsEntry.nombre}
                                onChange={ev => setEditCupsEntry(prev => ({ ...prev, nombre: ev.target.value }))}
                                className="w-full bg-white dark:bg-slate-900 border border-blue-300 dark:border-blue-600 rounded-lg px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                              />
                            </td>
                            <td className="px-4 py-2">
                              <select
                                value={editCupsEntry.tipo}
                                onChange={ev => setEditCupsEntry(prev => ({ ...prev, tipo: ev.target.value }))}
                                className="bg-white dark:bg-slate-900 border border-blue-300 dark:border-blue-600 rounded-lg px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/30 w-full"
                              >
                                <option value="">— Seleccionar —</option>
                                {metas.map(m => <option key={m.type} value={m.type}>{m.type}</option>)}
                              </select>
                            </td>
                            <td className="px-4 py-2 text-center">
                              <div className="flex items-center justify-center gap-1">
                                <button
                                  onClick={() => {
                                    setCustomCupsList(prev => prev.map(x => x.cups === e.cups ? { ...editCupsEntry, cups: e.cups } : x));
                                    setEditingCups(null);
                                  }}
                                  disabled={!editCupsEntry.tipo}
                                  className="text-blue-600 hover:text-blue-800 p-1.5 rounded-lg hover:bg-blue-100 dark:hover:bg-blue-500/20 transition-colors disabled:opacity-40"
                                  title="Guardar"
                                >
                                  <Check className="h-4 w-4" />
                                </button>
                                <button onClick={() => setEditingCups(null)} className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors" title="Cancelar">
                                  <X className="h-4 w-4" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ) : (
                          <tr key={e.cups} className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors">
                            <td className="px-4 py-3 font-mono text-blue-600 dark:text-blue-400 font-medium">{e.cups}</td>
                            <td className="px-4 py-3 text-slate-700 dark:text-slate-300">{e.nombre || <span className="text-slate-400 italic text-xs">Sin nombre</span>}</td>
                            <td className="px-4 py-3 text-slate-500 dark:text-slate-400 text-xs">{e.tipo}</td>
                            <td className="px-4 py-3 text-center">
                              <div className="flex items-center justify-center gap-1">
                                <button
                                  onClick={() => { setEditingCups(e.cups); setEditCupsEntry({ ...e }); }}
                                  className="text-blue-500 hover:text-blue-700 p-1.5 rounded-lg hover:bg-blue-50 dark:hover:bg-blue-500/10 transition-colors"
                                  title="Editar"
                                >
                                  <Pencil className="h-4 w-4" />
                                </button>
                                <button onClick={() => handleDeleteCustomCups(e.cups)} className="text-red-500 hover:text-red-700 p-1.5 rounded-lg hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors" title="Eliminar">
                                  <Trash2 className="h-4 w-4" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="glass-panel rounded-2xl p-8 text-center text-slate-500 dark:text-slate-400 border border-dashed border-slate-300 dark:border-slate-700">
                    No hay códigos CUPS personalizados. El procesamiento usa el mapa predeterminado integrado.
                  </div>
                )}
              </div>
            )}

            {/* --- TIPOS DE SERVICIO --- */}
            {maintTab === 'servicios' && (
              <div className="space-y-4">
                <h2 className="text-xl font-bold text-slate-800 dark:text-white flex items-center gap-2">
                  <Stethoscope className="h-5 w-5 text-purple-500" /> Tipos de Servicio
                </h2>

                {/* ── Metas y Periodo ── */}
                <div className="glass-panel rounded-2xl p-5 shadow-lg">
                  <div className="flex items-center justify-between mb-4">
                    <h3 className="text-sm font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-2">
                      <TrendingUp className="h-4 w-4 text-purple-500" /> Metas y Periodo
                    </h3>
                    <select
                      value={scale}
                      onChange={(e) => setScale(Number(e.target.value))}
                      className="appearance-none bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded-lg text-sm pl-3 pr-8 py-1.5 focus:ring-2 focus:ring-purple-500/50 outline-none cursor-pointer"
                    >
                      <option value="1">Mensual (x1)</option>
                      <option value="2">Bimestral (x2)</option>
                      <option value="3">Trimestral (x3)</option>
                      <option value="6">Semestral (x6)</option>
                      <option value="12">Anual (x12)</option>
                    </select>
                  </div>
                  <div className="max-h-[280px] overflow-y-auto pr-1 custom-scroll">
                    <table className="w-full text-sm text-left border-collapse">
                      <thead className="text-xs text-slate-500 dark:text-slate-400 uppercase bg-slate-100/80 dark:bg-slate-900/40 sticky top-0">
                        <tr>
                          <th className="px-3 py-2">On</th>
                          <th className="px-3 py-2">Servicio</th>
                          <th className="px-3 py-2 text-right">Meta Mes</th>
                          <th className="px-3 py-2 text-right">Progreso</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800/50">
                        {metas.map((m, idx) => (
                          <tr key={idx} className="hover:bg-slate-100/50 dark:hover:bg-slate-800/40 transition-colors">
                            <td className="px-3 py-2.5 text-center">
                              <input
                                type="checkbox"
                                checked={m.active}
                                onChange={(e) => { const nm = [...metas]; nm[idx].active = e.target.checked; setMetas(nm); }}
                                className="w-4 h-4 rounded border-slate-300 text-purple-600 focus:ring-purple-500/30 cursor-pointer"
                              />
                            </td>
                            <td className="px-3 py-2.5 text-slate-700 dark:text-slate-300 text-xs font-medium">{m.type}</td>
                            <td className="px-3 py-2.5 text-right">
                              <input
                                type="number"
                                value={m.monthlyGoal}
                                onChange={(e) => { const nm = [...metas]; nm[idx].monthlyGoal = Number(e.target.value); setMetas(nm); }}
                                className="w-24 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md px-2 py-1 text-right text-xs font-mono text-emerald-600 dark:text-emerald-400 focus:ring-1 focus:ring-purple-500 outline-none"
                              />
                            </td>
                            <td className="px-3 py-2.5 min-w-[90px]">
                              {(() => {
                                const d = chartData.find(c => c.name === m.type);
                                if (!d || d.meta === 0) return <span className="text-[10px] text-slate-400">—</span>;
                                return (
                                  <div className="flex items-center gap-1.5">
                                    <div className="flex-1 bg-slate-200 dark:bg-slate-700 rounded-full h-1.5 min-w-[36px]">
                                      <div className="h-1.5 rounded-full transition-all duration-500" style={{ width: `${d.cumplimiento}%`, backgroundColor: d.color }} />
                                    </div>
                                    <span className="text-[10px] font-mono font-bold" style={{ color: d.color }}>{d.cumplimiento}%</span>
                                  </div>
                                );
                              })()}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="glass-panel rounded-2xl p-5 shadow-lg">
                  <h3 className="text-sm font-semibold text-slate-700 dark:text-slate-300 mb-3">Agregar Tipo</h3>
                  <div className="flex gap-3">
                    <input
                      type="text"
                      placeholder="Nombre del tipo de servicio"
                      value={newTipoInput}
                      onChange={e => setNewTipoInput(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter') handleAddTipoServicio(); }}
                      className="flex-1 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-purple-500/30 outline-none"
                    />
                    <button
                      onClick={handleAddTipoServicio}
                      disabled={!newTipoInput.trim()}
                      className="flex items-center gap-2 px-4 py-2 bg-purple-600 hover:bg-purple-700 text-white rounded-lg text-sm font-medium transition-all disabled:opacity-50 shadow-md shadow-purple-500/20"
                    >
                      <Plus className="h-4 w-4" /> Agregar
                    </button>
                  </div>
                </div>

                <div className="glass-panel rounded-2xl overflow-hidden shadow-lg">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-100/80 dark:bg-slate-950/60 text-xs uppercase text-slate-500 dark:text-slate-400 tracking-wider">
                      <tr>
                        <th className="px-4 py-3 text-left w-10">#</th>
                        <th className="px-4 py-3 text-left">Tipo de Servicio</th>
                        <th className="px-4 py-3 text-right">Meta Mensual</th>
                        {isAdmin && <th className="px-4 py-3 text-right text-amber-600 dark:text-amber-400">Renuencias y Búsquedas Fallidas</th>}
                        <th className="px-4 py-3 text-center">Estado</th>
                        <th className="px-4 py-3 text-center w-16">Acción</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {metas.map((m, idx) => (
                        <tr key={idx} className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors">
                          <td className="px-4 py-3 text-slate-400 text-xs">{idx + 1}</td>
                          <td className="px-4 py-3 font-medium text-slate-800 dark:text-white">
                            {m.type}
                            {TIPOS_SERVICIOS_DEFAULT.includes(m.type) && (
                              <span className="ml-2 text-[10px] bg-slate-100 dark:bg-slate-800 text-slate-400 px-1.5 py-0.5 rounded">base</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right font-mono text-emerald-600 dark:text-emerald-400">{m.monthlyGoal || '—'}</td>
                          {isAdmin && (
                            <td className="px-4 py-3 text-right">
                              <input
                                type="number" min="0"
                                value={m.renuencias || 0}
                                onChange={e => setMetas(prev => prev.map((x, i) => i === idx ? { ...x, renuencias: Number(e.target.value) } : x))}
                                className="w-24 bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-500/30 rounded-md px-2 py-1 text-right text-xs font-mono text-amber-600 dark:text-amber-400 focus:ring-1 focus:ring-amber-500 outline-none"
                              />
                            </td>
                          )}
                          <td className="px-4 py-3 text-center">
                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${m.active ? 'bg-emerald-100 dark:bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'bg-slate-100 dark:bg-slate-800 text-slate-400'}`}>
                              {m.active ? 'Activo' : 'Inactivo'}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-center">
                            {!TIPOS_SERVICIOS_DEFAULT.includes(m.type) && (
                              <button onClick={() => handleDeleteTipoServicio(m.type)} className="text-red-500 hover:text-red-700 p-1.5 rounded-lg hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors">
                                <Trash2 className="h-4 w-4" />
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* --- USUARIOS (Admin only) --- */}
            {maintTab === 'usuarios' && isAdmin && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="text-xl font-bold text-slate-800 dark:text-white flex items-center gap-2">
                    <Users className="h-5 w-5 text-indigo-500" /> Gestión de Usuarios
                  </h2>
                  <button
                    onClick={() => { setUserForm({ username: '', password: '', nombre: '', role: 'general', permissions: ['dashboard','carga','prestadores','actas'] }); setEditUser(null); setShowUserForm(true); }}
                    className="flex items-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm font-medium transition-all shadow-md shadow-indigo-500/20"
                  >
                    <Plus className="h-4 w-4" /> Nuevo Usuario
                  </button>
                </div>

                <div className="glass-panel rounded-2xl overflow-hidden shadow-lg">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-100/80 dark:bg-slate-950/60 text-xs uppercase text-slate-500 dark:text-slate-400 tracking-wider">
                      <tr>
                        <th className="px-4 py-3 text-left">Nombre</th>
                        <th className="px-4 py-3 text-left">Usuario</th>
                        <th className="px-4 py-3 text-center">Rol</th>
                        <th className="px-4 py-3 text-center w-24">Acciones</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {users.map(u => (
                        <tr key={u.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors">
                          <td className="px-4 py-3 font-medium text-slate-800 dark:text-white">
                            {u.nombre}
                            {u.id === currentUser?.id && (
                              <span className="ml-2 text-[10px] bg-indigo-100 dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300 px-1.5 py-0.5 rounded font-bold">Tú</span>
                            )}
                          </td>
                          <td className="px-4 py-3 font-mono text-slate-600 dark:text-slate-400">{u.username}</td>
                          <td className="px-4 py-3 text-center">
                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${u.role === 'admin' ? 'bg-indigo-100 dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300' : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'}`}>
                              {u.role === 'admin' ? 'Admin' : 'General'}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-center">
                            <div className="flex justify-center gap-1">
                              <button
                                onClick={() => { setEditUser(u); setUserForm({ username: u.username, password: u.password, nombre: u.nombre, role: u.role, permissions: u.permissions ?? ['dashboard','carga','prestadores','actas'] }); setShowUserForm(true); }}
                                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-500 transition-colors"
                                title="Editar"
                              ><Pencil className="h-4 w-4" /></button>
                              <button
                                onClick={() => handleDeleteUser(u.id)}
                                className="p-1.5 rounded-lg hover:bg-red-50 dark:hover:bg-red-500/10 text-slate-500 hover:text-red-500 transition-colors"
                                title="Eliminar"
                              ><Trash2 className="h-4 w-4" /></button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

          </div>
        )}

      </main>

      {/* --- User Form Modal --- */}
      {showUserForm && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm animate-in fade-in">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-full max-w-md border border-slate-200 dark:border-slate-800 flex flex-col max-h-[90vh]">
            <div className="flex justify-between items-center p-6 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-lg font-bold text-slate-800 dark:text-white flex items-center gap-2">
                <Users className="h-5 w-5 text-indigo-500" />
                {editUser ? 'Editar Usuario' : 'Nuevo Usuario'}
              </h2>
              <button onClick={() => { setShowUserForm(false); setEditUser(null); }} className="p-2 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors">
                <X className="h-5 w-5 text-slate-500" />
              </button>
            </div>
            <div className="p-6 space-y-4 overflow-y-auto flex-1">
              <div>
                <label className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wide block mb-1">Nombre Completo</label>
                <input
                  type="text" value={userForm.nombre}
                  onChange={e => setUserForm(p => ({ ...p, nombre: e.target.value }))}
                  placeholder="Juan Pérez"
                  className="w-full bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-indigo-500/30 outline-none"
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wide block mb-1">Nombre de Usuario</label>
                <input
                  type="text" value={userForm.username}
                  onChange={e => setUserForm(p => ({ ...p, username: e.target.value }))}
                  placeholder="juanperez"
                  className="w-full bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-indigo-500/30 outline-none"
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wide block mb-1">Contraseña</label>
                <input
                  type="text" value={userForm.password}
                  onChange={e => setUserForm(p => ({ ...p, password: e.target.value }))}
                  placeholder="contraseña"
                  className="w-full bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-indigo-500/30 outline-none font-mono"
                />
              </div>
              {/* Rol base */}
              <div>
                <label className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wide block mb-2">Tipo de Acceso</label>
                <div className="grid grid-cols-2 gap-2">
                  {([
                    { value: 'general', label: 'General',        desc: 'Permisos personalizados', icon: '👤', color: 'indigo' },
                    { value: 'admin',   label: 'Administrador',  desc: 'Acceso completo',          icon: '🛡️', color: 'violet' },
                  ] as { value: 'admin'|'general'; label: string; desc: string; icon: string; color: string }[]).map(opt => {
                    const selected = userForm.role === opt.value;
                    return (
                      <button key={opt.value} type="button"
                        onClick={() => setUserForm(p => ({ ...p, role: opt.value }))}
                        className={`flex items-center gap-2 px-3 py-2.5 rounded-xl border-2 transition-all text-left ${selected ? (opt.color === 'violet' ? 'border-violet-500 bg-violet-50 dark:bg-violet-900/20' : 'border-indigo-500 bg-indigo-50 dark:bg-indigo-900/20') : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 bg-slate-50 dark:bg-slate-900'}`}>
                        <div className={`shrink-0 w-4 h-4 rounded-full border-2 flex items-center justify-center ${selected ? (opt.color === 'violet' ? 'border-violet-500' : 'border-indigo-500') : 'border-slate-300 dark:border-slate-600'}`}>
                          {selected && <div className={`w-2 h-2 rounded-full ${opt.color === 'violet' ? 'bg-violet-500' : 'bg-indigo-500'}`} />}
                        </div>
                        <span>{opt.icon}</span>
                        <div>
                          <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">{opt.label}</p>
                          <p className="text-[10px] text-slate-400">{opt.desc}</p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Permisos granulares — solo para rol General */}
              {userForm.role === 'general' && (
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <label className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wide">Permisos</label>
                    <div className="flex gap-2">
                      <button type="button" onClick={() => setUserForm(p => ({ ...p, permissions: ALL_PERMISSIONS.map(x => x.key) }))}
                        className="text-[10px] text-indigo-500 hover:text-indigo-700 font-medium">Todos</button>
                      <span className="text-slate-300">|</span>
                      <button type="button" onClick={() => setUserForm(p => ({ ...p, permissions: [] }))}
                        className="text-[10px] text-slate-400 hover:text-slate-600 font-medium">Ninguno</button>
                    </div>
                  </div>
                  <div className="space-y-1.5 border border-slate-200 dark:border-slate-700 rounded-xl p-3 bg-slate-50 dark:bg-slate-900/50">
                    {ALL_PERMISSIONS.map(perm => {
                      const checked = userForm.permissions.includes(perm.key);
                      return (
                        <label key={perm.key}
                          className={`flex items-center gap-3 px-3 py-2 rounded-lg cursor-pointer transition-all ${checked ? 'bg-white dark:bg-slate-800 shadow-sm' : 'hover:bg-white/60 dark:hover:bg-slate-800/40'}`}>
                          <div
                            onClick={() => setUserForm(p => ({
                              ...p,
                              permissions: checked ? p.permissions.filter(k => k !== perm.key) : [...p.permissions, perm.key]
                            }))}
                            className={`shrink-0 w-5 h-5 rounded-md border-2 flex items-center justify-center transition-all cursor-pointer ${checked ? 'bg-indigo-600 border-indigo-600' : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800'}`}>
                            {checked && <Check className="h-3 w-3 text-white" strokeWidth={3} />}
                          </div>
                          <span className="text-base leading-none">{perm.icon}</span>
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-medium text-slate-700 dark:text-slate-200">{perm.label}</p>
                            <p className="text-xs text-slate-400 truncate">{perm.desc}</p>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
              {userForm.role === 'admin' && (
                <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-violet-50 dark:bg-violet-900/20 border border-violet-200 dark:border-violet-800">
                  <ShieldCheck className="h-4 w-4 text-violet-500 shrink-0" />
                  <p className="text-xs text-violet-700 dark:text-violet-300">Acceso completo a todas las funciones del sistema</p>
                </div>
              )}
            </div>
            <div className="p-4 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-3 bg-slate-50/50 dark:bg-slate-900/50 rounded-b-2xl">
              <button
                onClick={() => { setShowUserForm(false); setEditUser(null); }}
                className="px-4 py-2 text-sm text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
              >Cancelar</button>
              <button
                onClick={handleSaveUser}
                disabled={!userForm.username.trim() || !userForm.password.trim() || !userForm.nombre.trim()}
                className="px-6 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium rounded-lg transition-all shadow-md shadow-indigo-500/20 disabled:opacity-50"
              >{editUser ? 'Actualizar' : 'Crear'} Usuario</button>
            </div>
          </div>
        </div>
      )}

      {/* --- Monitor Acta Preview Modal --- */}
      {monitorPreviewActa && (() => {
        const a = monitorPreviewActa;
        const prog = a.servicios?.reduce((acc,sv)=>acc+sv.programado,0)??0;
        const ejec = a.servicios?.reduce((acc,sv)=>acc+Math.min(sv.ejecutado,sv.programado),0)??0;
        const cumpl = prog > 0 ? Math.round(ejec/prog*100) : 0;
        const cumplColor = cumpl >= 100 ? 'text-emerald-600 bg-emerald-50 dark:bg-emerald-500/10' : cumpl >= 70 ? 'text-amber-600 bg-amber-50 dark:bg-amber-500/10' : 'text-red-600 bg-red-50 dark:bg-red-500/10';
        return (
          <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-in fade-in" onClick={() => setMonitorPreviewActa(null)}>
            <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()}>

              {/* Header */}
              <div className="flex justify-between items-start p-6 border-b border-slate-200 dark:border-slate-700">
                <div className="space-y-1">
                  <p className="text-xs font-semibold uppercase tracking-widest text-indigo-500">Acta de Evaluación</p>
                  <h2 className="text-xl font-bold text-slate-800 dark:text-white">N° {a.numero}</h2>
                </div>
                <button onClick={() => setMonitorPreviewActa(null)} className="p-2 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition-colors shrink-0">
                  <X className="h-5 w-5 text-slate-400" />
                </button>
              </div>

              <div className="flex-1 overflow-auto custom-scroll p-6 space-y-5">

                {/* IPS / Contrato */}
                <div className="border border-slate-200 dark:border-slate-700 rounded-xl overflow-hidden">
                  <div className="bg-slate-50 dark:bg-slate-800 px-4 py-2 text-xs font-semibold uppercase tracking-wider text-slate-500">Prestador</div>
                  <div className="px-4 py-3 space-y-1">
                    <p className="font-bold text-slate-800 dark:text-white text-base">{a.empresa}</p>
                    <div className="flex flex-wrap gap-x-6 gap-y-0.5 text-sm text-slate-500">
                      <span>NIT: <strong className="text-slate-700 dark:text-slate-300">{a.nit}</strong></span>
                      <span>Contrato: <strong className="text-slate-700 dark:text-slate-300">{a.contrato}</strong></span>
                      <span>Régimen: <strong className={a.regimen === 'CONTRIBUTIVO' ? 'text-orange-500' : 'text-emerald-600'}>{a.regimen || 'SUBSIDIADO'}</strong></span>
                    </div>
                    <div className="flex flex-wrap gap-x-6 gap-y-0.5 text-sm text-slate-500">
                      <span>Período: <strong className="text-slate-700 dark:text-slate-300">{a.periodoEvaluado}</strong></span>
                      <span>Vigencia: <strong className="text-slate-700 dark:text-slate-300">{a.vigencia}</strong></span>
                      <span>Fecha acta: <strong className="text-slate-700 dark:text-slate-300">{a.fechaActa}</strong></span>
                    </div>
                    {a.funcionario && <p className="text-sm text-slate-500">Funcionario: <strong className="text-slate-700 dark:text-slate-300">{a.funcionario}</strong></p>}
                  </div>
                </div>

                {/* Resultado global */}
                <div className={`rounded-xl p-4 flex items-center justify-between ${cumplColor}`}>
                  <span className="font-semibold text-sm">Cumplimiento global</span>
                  <span className="text-3xl font-bold">{cumpl}%</span>
                </div>

                {/* Tabla servicios */}
                {a.servicios && a.servicios.length > 0 && (
                  <div className="border border-slate-200 dark:border-slate-700 rounded-xl overflow-hidden">
                    <div className="bg-slate-50 dark:bg-slate-800 px-4 py-2 text-xs font-semibold uppercase tracking-wider text-slate-500">Servicios</div>
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-700 text-xs text-slate-400 uppercase">
                          <th className="text-left px-4 py-2">Tipo de Servicio</th>
                          <th className="text-right px-4 py-2">Programado</th>
                          <th className="text-right px-4 py-2">Ejecutado</th>
                          <th className="text-right px-4 py-2">%</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {a.servicios.map((sv, i) => {
                          const sp = sv.programado > 0 ? Math.round(Math.min(sv.ejecutado, sv.programado) / sv.programado * 100) : 0;
                          return (
                            <tr key={i} className="hover:bg-slate-50 dark:hover:bg-slate-800/30">
                              <td className="px-4 py-2.5 text-slate-700 dark:text-slate-300 font-medium">{sv.tipo}</td>
                              <td className="px-4 py-2.5 text-right font-mono text-slate-500">{sv.programado.toLocaleString()}</td>
                              <td className="px-4 py-2.5 text-right font-mono text-slate-500">{sv.ejecutado.toLocaleString()}</td>
                              <td className={`px-4 py-2.5 text-right font-bold ${sp >= 100 ? 'text-emerald-600' : sp >= 70 ? 'text-amber-500' : 'text-red-500'}`}>{sp}%</td>
                            </tr>
                          );
                        })}
                      </tbody>
                      <tfoot className="border-t-2 border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800">
                        <tr>
                          <td className="px-4 py-2.5 font-bold text-slate-700 dark:text-slate-200">TOTAL</td>
                          <td className="px-4 py-2.5 text-right font-bold font-mono text-slate-700 dark:text-slate-200">{prog.toLocaleString()}</td>
                          <td className="px-4 py-2.5 text-right font-bold font-mono text-slate-700 dark:text-slate-200">{ejec.toLocaleString()}</td>
                          <td className={`px-4 py-2.5 text-right font-bold text-lg ${cumpl >= 100 ? 'text-emerald-600' : cumpl >= 70 ? 'text-amber-500' : 'text-red-500'}`}>{cumpl}%</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* --- Duplicates Modal --- */}
      {showDuplicates && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm animate-in fade-in">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-full max-w-4xl max-h-[80vh] flex flex-col border border-slate-200 dark:border-slate-800">
            <div className="flex justify-between items-center p-6 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-xl font-bold flex items-center gap-2 text-slate-800 dark:text-white">
                <FileWarning className="text-amber-500 h-6 w-6" /> Auditoría de Duplicados
              </h2>
              <div className="flex gap-2">
                 <button 
                  onClick={handleRemoveAllDuplicates}
                  className="flex items-center gap-2 px-3 py-1.5 bg-red-100 dark:bg-red-500/20 text-red-700 dark:text-red-300 rounded-lg text-sm font-medium hover:bg-red-200 dark:hover:bg-red-500/30 transition-colors mr-2"
                >
                  <Scissors className="h-4 w-4" /> Limpieza Masiva
                </button>

                 <button 
                  onClick={handleExportDuplicates}
                  className="flex items-center gap-2 px-3 py-1.5 bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 rounded-lg text-sm font-medium hover:bg-emerald-200 dark:hover:bg-emerald-500/30 transition-colors"
                >
                  <Download className="h-4 w-4" /> Excel
                </button>
                <button onClick={() => setShowDuplicates(false)} className="p-2 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors">
                  <X className="h-5 w-5 text-slate-500" />
                </button>
              </div>
            </div>
            
            <div className="flex-1 overflow-auto custom-scroll p-0">
               <table className="w-full text-left text-sm text-slate-600 dark:text-slate-300">
                  <thead className="bg-slate-100/90 dark:bg-slate-950/80 text-slate-500 dark:text-slate-400 text-xs uppercase tracking-wider sticky top-0 z-10">
                    <tr>
                       <th className="p-4">Paciente</th>
                       <th className="p-4">CUPS</th>
                       <th className="p-4">Fecha</th>
                       <th className="p-4 text-center">Repeticiones</th>
                       <th className="p-4 text-right">Acción</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800/50">
                    {duplicatesList.map((d, idx) => (
                      <tr key={idx} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/30">
                        <td className="p-4">
                          <div className="font-mono font-bold">{d.paciente}</div>
                          <div className="text-xs text-slate-500">{d.nombre_paciente}</div>
                        </td>
                        <td className="p-4">
                          <div className="font-mono text-purple-600 dark:text-purple-400">{d.cups}</div>
                          <div className="text-xs text-slate-500 truncate max-w-[250px]">{d.nombre_cups}</div>
                        </td>
                        <td className="p-4 font-mono">{d.fecha}</td>
                        <td className="p-4 text-center font-bold text-red-500">{d.repeticiones}</td>
                        <td className="p-4 text-right">
                          <button 
                            onClick={() => handleRemoveDuplicate(d.id)}
                            className="text-red-500 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-900/20 p-2 rounded-lg transition-colors text-xs font-bold"
                            title="Eliminar excedentes (dejar 1)"
                          >
                             Dejar Único
                          </button>
                        </td>
                      </tr>
                    ))}
                    {duplicatesList.length === 0 && (
                      <tr>
                        <td colSpan={5} className="p-8 text-center text-slate-500">
                          <div className="flex flex-col items-center gap-2">
                            <CheckCircle className="h-8 w-8 text-emerald-500" />
                            <p>No se encontraron atenciones duplicadas exactas.</p>
                          </div>
                        </td>
                      </tr>
                    )}
                  </tbody>
               </table>
            </div>

            <div className="p-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 rounded-b-2xl">
               <p className="text-xs text-slate-500 text-center">
                 * Se consideran duplicados: Mismo Documento + Mismo Código CUPS + Misma Fecha de Servicio.
               </p>
            </div>
          </div>
        </div>
      )}

            {/* --- MONITOR (Admin only) --- */}
            {maintTab === 'monitor' && isSuperAdmin && (() => {
              const fmt = (b: number) => b >= 1048576 ? `${(b/1048576).toFixed(2)} MB` : b >= 1024 ? `${(b/1024).toFixed(1)} KB` : `${b} B`;
              const pct = (used: number, total: number) => total > 0 ? Math.min(100, Math.round(used/total*100)) : 0;
              const s = monitorStats;
              const heapPct    = s ? pct(s.heapUsed, s.heapLimit) : 0;
              const lsPct      = s ? pct(s.lsUsed, 5242880) : 0;   // localStorage ~5 MB limit
              const stPct      = s ? pct(s.storageUsage, s.storageQuota) : 0;
              const upFmt = (sec: number) => { const h=Math.floor(sec/3600),m=Math.floor((sec%3600)/60),ss=sec%60; return `${h}h ${m}m ${ss}s`; };
              const barColor = (p: number) => p < 60 ? 'bg-emerald-500' : p < 85 ? 'bg-amber-500' : 'bg-red-500';

              return (
                <div className="space-y-5 animate-in fade-in duration-300">
                  <div className="flex items-center gap-3">
                    <Activity className="h-5 w-5 text-indigo-500" />
                    <h2 className="text-xl font-bold text-slate-800 dark:text-white">Monitor de Recursos</h2>
                    <span className="flex items-center gap-1.5 text-xs text-emerald-500 font-medium">
                      <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" /> EN VIVO
                    </span>
                    {s && <span className="ml-auto text-xs text-slate-400">Activo: {upFmt(s.uptime)}</span>}
                  </div>

                  {!s ? (
                    <p className="text-sm text-slate-400">Cargando métricas...</p>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">

                      {/* Memoria JS Heap */}
                      <div className="glass-panel rounded-2xl p-5 space-y-3">
                        <div className="flex items-center gap-2 text-sm font-semibold text-slate-700 dark:text-slate-200">
                          <Server className="h-4 w-4 text-indigo-500" /> Memoria JavaScript
                        </div>
                        <div className="space-y-1.5">
                          <div className="flex justify-between text-xs text-slate-500">
                            <span>Usada: <span className="font-bold text-slate-700 dark:text-slate-200">{fmt(s.heapUsed)}</span></span>
                            <span>{heapPct}%</span>
                          </div>
                          <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                            <div className={`h-full rounded-full transition-all duration-500 ${barColor(heapPct)}`} style={{ width: `${heapPct}%` }} />
                          </div>
                          <div className="text-xs text-slate-400">Total asignada: {fmt(s.heapTotal)} / Límite: {fmt(s.heapLimit)}</div>
                        </div>
                      </div>

                      {/* localStorage */}
                      <div className="glass-panel rounded-2xl p-5 space-y-3">
                        <div className="flex items-center gap-2 text-sm font-semibold text-slate-700 dark:text-slate-200">
                          <Database className="h-4 w-4 text-blue-500" /> LocalStorage
                        </div>
                        <div className="space-y-1.5">
                          <div className="flex justify-between text-xs text-slate-500">
                            <span>Usado: <span className="font-bold text-slate-700 dark:text-slate-200">{fmt(s.lsUsed)}</span></span>
                            <span>{lsPct}%</span>
                          </div>
                          <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                            <div className={`h-full rounded-full transition-all duration-500 ${barColor(lsPct)}`} style={{ width: `${lsPct}%` }} />
                          </div>
                          <div className="text-xs text-slate-400">Límite navegador: ~5 MB</div>
                        </div>
                        <div className="space-y-1 pt-1 border-t border-slate-200 dark:border-slate-700 max-h-40 overflow-y-auto custom-scroll">
                          {s.lsKeys.map(k => (
                            <div key={k.key} className="flex justify-between text-xs">
                              <span className="text-slate-500 truncate max-w-[70%]">{k.key}</span>
                              <span className="font-medium text-slate-700 dark:text-slate-300 shrink-0">{fmt(k.size)}</span>
                            </div>
                          ))}
                        </div>
                      </div>

                      {/* Origin Storage (IndexedDB + Cache + SW) */}
                      <div className="glass-panel rounded-2xl p-5 space-y-3">
                        <div className="flex items-center gap-2 text-sm font-semibold text-slate-700 dark:text-slate-200">
                          <HardDrive className="h-4 w-4 text-purple-500" /> Almacenamiento Origen
                        </div>
                        <div className="space-y-1.5">
                          <div className="flex justify-between text-xs text-slate-500">
                            <span>Usado: <span className="font-bold text-slate-700 dark:text-slate-200">{fmt(s.storageUsage)}</span></span>
                            <span>{stPct}%</span>
                          </div>
                          <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                            <div className={`h-full rounded-full transition-all duration-500 ${barColor(stPct)}`} style={{ width: `${stPct}%` }} />
                          </div>
                          <div className="text-xs text-slate-400">Cuota total: {fmt(s.storageQuota)}</div>
                        </div>
                        <p className="text-xs text-slate-400 pt-1 border-t border-slate-200 dark:border-slate-700">Incluye: localStorage, IndexedDB, Cache API</p>
                      </div>

                      {/* Servidor Contabo / PocketBase */}
                      <div className="glass-panel rounded-2xl p-5 space-y-3 md:col-span-2 xl:col-span-3">
                        <div className="flex items-center gap-2 text-sm font-semibold text-slate-700 dark:text-slate-200">
                          <Server className="h-4 w-4 text-cyan-500" /> Servidor Contabo — PocketBase
                          {serverPing && (
                            <span className={`ml-auto text-xs font-medium px-2 py-0.5 rounded-full ${serverPing.status === 'ok' ? 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400' : serverPing.status === 'error' ? 'bg-red-100 dark:bg-red-500/20 text-red-700 dark:text-red-400' : 'bg-amber-100 dark:bg-amber-500/20 text-amber-700 dark:text-amber-400'}`}>
                              {serverPing.status === 'ok' ? '● En línea' : serverPing.status === 'error' ? '● Sin respuesta' : '● Verificando...'}
                            </span>
                          )}
                        </div>
                        {/* Tiles: latencia + RAM + disco */}
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                          <div className="bg-slate-50 dark:bg-slate-800/50 rounded-xl p-3 text-center">
                            <p className={`text-lg font-bold ${serverPing?.ms != null ? (serverPing.ms < 300 ? 'text-emerald-500' : serverPing.ms < 700 ? 'text-amber-500' : 'text-red-500') : 'text-slate-400'}`}>
                              {serverPing?.status === 'checking' ? '...' : serverPing?.ms != null ? `${serverPing.ms} ms` : '—'}
                            </p>
                            <p className="text-xs text-slate-500 mt-0.5">Latencia API</p>
                          </div>
                          <div className="bg-slate-50 dark:bg-slate-800/50 rounded-xl p-3 text-center">
                            <p className={`text-lg font-bold ${serverMetrics ? (serverMetrics.ram.pct < 60 ? 'text-emerald-500' : serverMetrics.ram.pct < 85 ? 'text-amber-500' : 'text-red-500') : 'text-slate-400'}`}>
                              {serverMetrics ? `${serverMetrics.ram.pct}%` : '—'}
                            </p>
                            <p className="text-xs text-slate-500 mt-0.5">RAM {serverMetrics ? `${serverMetrics.ram.used}/${serverMetrics.ram.total} MB` : 'no disponible'}</p>
                          </div>
                          <div className="bg-slate-50 dark:bg-slate-800/50 rounded-xl p-3 text-center">
                            <p className={`text-lg font-bold ${serverMetrics ? (serverMetrics.disk.pct < 60 ? 'text-emerald-500' : serverMetrics.disk.pct < 85 ? 'text-amber-500' : 'text-red-500') : 'text-slate-400'}`}>
                              {serverMetrics ? `${serverMetrics.disk.pct}%` : '—'}
                            </p>
                            <p className="text-xs text-slate-500 mt-0.5">Disco {serverMetrics ? `${serverMetrics.disk.used}/${serverMetrics.disk.total}` : 'no disponible'}</p>
                          </div>
                          <div className="bg-slate-50 dark:bg-slate-800/50 rounded-xl p-3 text-center">
                            <p className="text-lg font-bold text-cyan-500">VPS</p>
                            <p className="text-xs text-slate-500 mt-0.5">Contabo EU</p>
                          </div>
                        </div>

                        {/* Barras RAM y Disco */}
                        {serverMetrics ? (
                          <div className="space-y-2.5">
                            {[
                              { label: `RAM — ${serverMetrics.ram.used} MB usados de ${serverMetrics.ram.total} MB`, pct: serverMetrics.ram.pct },
                              { label: `Disco — ${serverMetrics.disk.used} usados de ${serverMetrics.disk.total}`, pct: serverMetrics.disk.pct },
                            ].map(b => (
                              <div key={b.label} className="space-y-1">
                                <div className="flex justify-between text-xs text-slate-500">
                                  <span>{b.label}</span>
                                  <span className="font-bold">{b.pct}%</span>
                                </div>
                                <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                                  <div className={`h-full rounded-full transition-all duration-500 ${b.pct < 60 ? 'bg-emerald-500' : b.pct < 85 ? 'bg-amber-500' : 'bg-red-500'}`} style={{ width: `${b.pct}%` }} />
                                </div>
                              </div>
                            ))}
                            <p className="text-xs text-slate-400">Actualizado: {serverMetrics.ts}</p>
                          </div>
                        ) : (
                          <div className="rounded-xl border border-dashed border-amber-300 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-400 space-y-1">
                            <p className="font-semibold">⚠️ Métricas RAM/Disco no disponibles</p>
                            <p>Requiere configurar el agente de métricas en el VPS. Ejecuta en el servidor:</p>
                            <pre className="mt-1 font-mono text-[10px] bg-amber-100/60 dark:bg-amber-500/10 rounded p-2 whitespace-pre-wrap select-all">{`# 1. Crear script
cat > /usr/local/bin/metrics.sh << 'EOF'
#!/bin/bash
RAM=$(free -m | awk 'NR==2{printf "{\\"used\\":%s,\\"total\\":%s,\\"pct\\":%d}",$3,$2,$3*100/$2}')
DISK=$(df / | awk 'NR==2{p=int($5);printf "{\\"used\\":\\"%s\\",\\"total\\":\\"%s\\",\\"pct\\":%d}",$3,$2,p}')
echo "{\\"ram\\":$RAM,\\"disk\\":$DISK,\\"ts\\":\\"$(date -u +%H:%M:%S UTC)\\"}" > /var/www/html/metrics.json
EOF
chmod +x /usr/local/bin/metrics.sh

# 2. Ejecutar cada 60 s (cron)
echo "* * * * * root /usr/local/bin/metrics.sh; sleep 30; /usr/local/bin/metrics.sh" >> /etc/crontab

# 3. Agregar CORS en nginx (dentro del server block):
# location /metrics.json {
#   add_header Access-Control-Allow-Origin *;
#   root /var/www/html;
# }`}</pre>
                          </div>
                        )}

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs text-slate-500 border-t border-slate-200 dark:border-slate-700 pt-3">
                          <div className="flex items-center gap-1.5"><span className="text-slate-400">🌐 Host:</span> <span className="font-mono text-slate-600 dark:text-slate-300">evaluacion-db.duckdns.org</span></div>
                          <div className="flex items-center gap-1.5"><span className="text-slate-400">🖧 IP:</span> <span className="font-mono text-slate-600 dark:text-slate-300">207.180.243.127</span></div>
                          <div className="flex items-center gap-1.5"><span className="text-slate-400">🕐 Verificado:</span> <span className="text-slate-600 dark:text-slate-300">{serverPing?.checkedAt || '—'}</span></div>
                          <div className="flex items-center gap-1.5"><span className="text-slate-400">🗃️ DB:</span> <span className="font-mono text-slate-600 dark:text-slate-300">PocketBase · app_storage</span></div>
                          <div className="flex items-center gap-1.5"><span className="text-slate-400">🔒 Proxy:</span> <span className="text-slate-600 dark:text-slate-300">nginx + SSL 443→8090</span></div>
                          <div className="flex items-center gap-1.5"><span className="text-slate-400">🔄 Certbot:</span> <span className="text-emerald-600 dark:text-emerald-400">Renovación automática</span></div>
                        </div>
                      </div>

                      {/* Registros */}
                      <div className="glass-panel rounded-2xl p-5 space-y-3 md:col-span-2 xl:col-span-3">
                        <div className="flex items-center gap-2 text-sm font-semibold text-slate-700 dark:text-slate-200">
                          <ClipboardList className="h-4 w-4 text-emerald-500" /> Registros en App
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                          {[
                            { label: 'Prestadores', val: prestadores.length, color: 'text-indigo-500' },
                            { label: 'Actas',       val: actas.length,       color: 'text-blue-500' },
                            { label: 'Usuarios',    val: users.length,       color: 'text-purple-500' },
                            { label: 'CUPS custom', val: customCupsList.length, color: 'text-emerald-500' },
                          ].map(item => (
                            <div key={item.label} className="bg-slate-50 dark:bg-slate-800/50 rounded-xl p-3 text-center">
                              <p className={`text-2xl font-bold ${item.color}`}>{item.val}</p>
                              <p className="text-xs text-slate-500 mt-0.5">{item.label}</p>
                            </div>
                          ))}
                        </div>
                      </div>

                      {/* Ranking actas por usuario */}
                      {(() => {
                        const rankMap: Record<string, number> = {};
                        actas.forEach(a => {
                          // creadoPor si existe, sino funcionario como fallback para actas históricas
                          const nombre = (a.creadoPor
                            ? (users.find(u => u.username === a.creadoPor)?.nombre || a.creadoPor)
                            : a.funcionario || '(sin registro)'
                          ).trim() || '(sin registro)';
                          rankMap[nombre] = (rankMap[nombre] || 0) + 1;
                        });
                        const ranking = Object.entries(rankMap).sort((a, b) => b[1] - a[1]);
                        const maxTotal = ranking[0]?.[1] || 1;
                        const medals = ['🥇', '🥈', '🥉'];
                        const barColors = ['bg-amber-400', 'bg-slate-400', 'bg-orange-400'];
                        return (
                          <div className="glass-panel rounded-2xl p-5 space-y-4 md:col-span-2 xl:col-span-3">
                            <div className="flex items-center gap-2 text-sm font-semibold text-slate-700 dark:text-slate-200">
                              <Trophy className="h-4 w-4 text-amber-500" /> Ranking — Actas generadas por usuario
                              <span className="ml-auto text-xs font-normal text-slate-400">{actas.length} actas en total</span>
                            </div>
                            {ranking.length === 0 ? (
                              <p className="text-xs text-slate-400">Sin datos aún.</p>
                            ) : (
                              <div className="space-y-3">
                                {ranking.map(([nombre, total], idx) => {
                                  const pct = Math.round((total / maxTotal) * 100);
                                  return (
                                    <div key={nombre} className="flex items-center gap-3">
                                      <span className="text-lg w-7 shrink-0 text-center">{medals[idx] || `${idx + 1}.`}</span>
                                      <div className="flex-1 min-w-0">
                                        <div className="flex items-baseline justify-between mb-1">
                                          <span className="font-semibold text-slate-700 dark:text-slate-200 truncate text-sm">{nombre}</span>
                                          <span className={`font-bold text-base shrink-0 ml-3 ${idx === 0 ? 'text-amber-500' : idx === 1 ? 'text-slate-500' : idx === 2 ? 'text-orange-500' : 'text-indigo-500'}`}>{total}</span>
                                        </div>
                                        <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                                          <div className={`h-full rounded-full transition-all duration-700 ${idx < 3 ? barColors[idx] : 'bg-indigo-400'}`} style={{ width: `${pct}%` }} />
                                        </div>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })()}

                    </div>
                  )}
                </div>
              );
            })()}

            {/* ── Panel duplicados — bloque separado del Monitor IIFE ── */}
            {maintTab === 'monitor' && isSuperAdmin && (() => {
              const calcPct = (a: Acta) => { const prog = a.servicios?.reduce((acc,sv)=>acc+sv.programado,0)??0; const ejec = a.servicios?.reduce((acc,sv)=>acc+Math.min(sv.ejecutado,sv.programado),0)??0; return prog>0?ejec/prog:0; };
              const dupObj: Record<string, Acta[]> = {};
              actas.forEach(a => {
                if (!a.contrato) return;
                const k = `${a.contrato}||${a.regimen||'SUBSIDIADO'}||${a.periodoEvaluado}`;
                if (!dupObj[k]) dupObj[k] = [];
                dupObj[k].push(a);
              });
              const dupGrupos = Object.entries(dupObj).filter(e => e[1].length > 1);
              const dupSobran = dupGrupos.reduce((acc, e) => acc + e[1].length - 1, 0);
              return (
                <div className="glass-panel rounded-2xl p-5 space-y-4 border border-amber-200 dark:border-amber-500/30 mt-4">
                  <div className="flex items-center justify-between flex-wrap gap-3">
                    <div className="flex items-center gap-2">
                      <AlertTriangle className="h-5 w-5 text-amber-500" />
                      <h3 className="font-bold text-slate-800 dark:text-white">Actas Duplicadas</h3>
                      {dupGrupos.length === 0
                        ? <span className="text-xs bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 px-2 py-0.5 rounded-full font-medium">Sin duplicados detectados</span>
                        : <span className="text-xs bg-amber-100 dark:bg-amber-500/20 text-amber-700 dark:text-amber-400 px-2 py-0.5 rounded-full font-medium">{dupSobran} actas a eliminar en {dupGrupos.length} grupo{dupGrupos.length!==1?'s':''}</span>
                      }
                    </div>
                    {dupGrupos.length > 0 && (
                      <button
                        onClick={() => {
                          if (!window.confirm(`Se eliminarán ${dupSobran} actas duplicadas (se conserva la de mayor % por NIT + régimen + período).\n\n¿Confirmar limpieza?`)) return;
                          const idsEliminar = new Set<string>();
                          dupGrupos.forEach(entry => {
                            const grupo = entry[1];
                            const mejor = grupo.reduce((a,b) => calcPct(a)>=calcPct(b)?a:b);
                            grupo.forEach(a => { if (a.id !== mejor.id) idsEliminar.add(a.id); });
                          });
                          setActas(prev => prev.filter(a => !idsEliminar.has(a.id)));
                          setMessage({ type: 'success', text: `Limpieza completada: ${idsEliminar.size} actas duplicadas eliminadas.` });
                        }}
                        className="flex items-center gap-2 px-4 py-2 bg-amber-500 hover:bg-amber-600 text-white rounded-xl text-sm font-medium transition-colors shadow-sm"
                      >
                        <Trash2 className="h-4 w-4" /> Limpiar duplicados
                      </button>
                    )}
                  </div>
                  {dupGrupos.length > 0 && (
                    <div className="space-y-2 max-h-72 overflow-y-auto custom-scroll">
                      {dupGrupos.map(entry => {
                        const parts = entry[0].split('||');
                        const grupo = entry[1];
                        const mejor = grupo.reduce((a,b)=>calcPct(a)>=calcPct(b)?a:b);
                        return (
                          <div key={entry[0]} className="bg-amber-50 dark:bg-amber-500/10 rounded-xl p-3 border border-amber-100 dark:border-amber-500/20 space-y-1.5">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-semibold text-sm text-slate-800 dark:text-slate-100 truncate max-w-xs">{grupo[0].empresa||grupo[0].nit}</span>
                              <span className="text-[10px] font-mono text-slate-500">NIT: {parts[0]}</span>
                              <span className={`text-[10px] font-bold ${parts[1]==='CONTRIBUTIVO'?'text-orange-500':'text-emerald-600'}`}>{parts[1]}</span>
                              <span className="text-[10px] text-slate-500">{parts[2]}</span>
                            </div>
                            <div className="space-y-1 pl-2">
                              {grupo.map(a => {
                                const cumpl = Math.round(calcPct(a)*100);
                                const esMejor = a.id === mejor.id;
                                return (
                                  <div key={a.id} className={`flex items-center gap-2 text-[11px] rounded-lg px-2 py-1.5 ${esMejor?'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-800 dark:text-emerald-300':'bg-red-50 dark:bg-red-500/10 text-red-700 dark:text-red-400'}`}>
                                    <span className={`font-mono font-bold ${!esMejor?'line-through opacity-60':''}`}>{a.numero}</span>
                                    <span className={`text-[10px] ${!esMejor?'line-through opacity-60':''}`}>{a.contrato}</span>
                                    <span className={`font-bold ${!esMejor?'line-through opacity-60':''}`}>{cumpl}%</span>
                                    <span className="shrink-0">{esMejor?'✓ conservar':'✗ duplicada'}</span>
                                    <div className="ml-auto flex items-center gap-1 shrink-0">
                                      <button
                                        onClick={() => setMonitorPreviewActa(a)}
                                        title="Ver acta"
                                        className="p-1 rounded-lg hover:bg-white/60 dark:hover:bg-white/10 transition-colors text-slate-500 hover:text-indigo-600"
                                      >
                                        <Eye className="h-3.5 w-3.5" />
                                      </button>
                                      <button
                                        onClick={() => {
                                          if (!window.confirm(`¿Eliminar el acta ${a.numero} (${cumpl}% — ${a.contrato})?`)) return;
                                          setActas(prev => prev.filter(x => x.id !== a.id));
                                          setMessage({ type: 'success', text: `Acta ${a.numero} eliminada.` });
                                        }}
                                        title="Eliminar acta"
                                        className="p-1 rounded-lg hover:bg-white/60 dark:hover:bg-white/10 transition-colors text-slate-500 hover:text-red-600"
                                      >
                                        <Trash2 className="h-3.5 w-3.5" />
                                      </button>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* ── Panel Radicación — integración con radicacion.vercel.app ── */}
            {maintTab === 'monitor' && isSuperAdmin && (() => {
              const RAD_TOKEN = 'DUSAKAWI-RIPS-2026';
              const RAD_BASE  = 'https://radicacion.vercel.app';
              const MESES_N   = ['ENE','FEB','MAR','ABR','MAY','JUN','JUL','AGO','SEP','OCT','NOV','DIC'];
              const REG_LABEL: Record<string, string> = { RS: 'Subsidiado', RC: 'Contributivo' };

              const doFetchRad = () => {
                setRadFetching(true); setRadError(null);
                fetch(`${RAD_BASE}/api/evaluar`, { headers: { 'x-token': RAD_TOKEN }, cache: 'no-store' })
                  .then(r => r.ok ? r.json() : r.text().then(t => Promise.reject(`Error ${r.status}: ${t}`)))
                  .then(d => { setRadData(d); setRadLastFetch(new Date().toLocaleTimeString('es-CO')); })
                  .catch((e: any) => setRadError(String(e?.message || e)))
                  .finally(() => setRadFetching(false));
              };

              // Trimestres: informational columns only
              const TRIMS = [
                { id: '1T', label: 'Mar',       anio: 2026, meses: [3] },
                { id: '2T', label: 'Abr-Jun',   anio: 2026, meses: [4,5,6] },
                { id: '3T', label: 'Jul-Sep',   anio: 2026, meses: [7,8,9] },
                { id: '4T', label: 'Oct-Dic',   anio: 2026, meses: [10,11,12] },
                { id: 'OS', label: 'Ene-Feb\'27', anio: 2027, meses: [1,2] },
              ];

              const registrosPor = (contrato: string, anio: number, mes: number, reg: string) =>
                (radData?.registros || []).filter((r: any) =>
                  r.contrato === contrato && r.periodo_anio === anio && r.periodo_mes === mes && r.regimen === reg);

              const trimStatus = (contrato: string, t: typeof TRIMS[0], reg: string): 'ok' | 'parcial' | 'no' => {
                const conRad = t.meses.filter(m => registrosPor(contrato, t.anio, m, reg).length > 0);
                if (conRad.length === t.meses.length) return 'ok';
                if (conRad.length > 0) return 'parcial';
                return 'no';
              };

              // Meses disponibles para un contrato+regimen desde marzo 2026
              const mesesDisponibles = (contrato: string, reg: string) => {
                const out: { anio: number; mes: number }[] = [];
                // 2026: marzo a diciembre
                for (let m = 3; m <= 12; m++) {
                  if (registrosPor(contrato, 2026, m, reg).length > 0) out.push({ anio: 2026, mes: m });
                }
                // 2027: enero y febrero (Otro sí)
                for (let m = 1; m <= 2; m++) {
                  if (registrosPor(contrato, 2027, m, reg).length > 0) out.push({ anio: 2027, mes: m });
                }
                return out;
              };

              interface RadContrato { contrato: string; prestador: string; nit: string; municipio: string }
              const contratos: RadContrato[] = radData?.contratos || [];

              // Calcular regimenes con al menos 1 mes radicado desde marzo
              const rows = contratos.map(c => {
                const regs = [...new Set(
                  (radData?.registros || [])
                    .filter((r: any) => r.contrato === c.contrato &&
                      ((r.periodo_anio === 2026 && r.periodo_mes >= 3) || (r.periodo_anio === 2027 && r.periodo_mes <= 2)))
                    .map((r: any) => r.regimen || 'RS')
                )] as string[];
                return { ...c, regs, mesesPor: (reg: string) => mesesDisponibles(c.contrato, reg) };
              }).filter(c => c.regs.length > 0);

              const handleEvaluar = async (c: RadContrato, reg: string, meses: { anio: number; mes: number }[]) => {
                const key = `${c.contrato}|${reg}`;
                setRadEvaluando(key);
                const archivos: File[] = [];
                for (const { anio, mes } of meses) {
                  try {
                    const url = `${RAD_BASE}/api/rips-ext?contrato=${encodeURIComponent(c.contrato)}&anio=${anio}&mes=${mes}&regimen=${reg}&formato=txt`;
                    const resp = await fetch(url, { headers: { 'x-token': RAD_TOKEN } });
                    if (!resp.ok) {
                      setMessage({ type: 'error', text: `Error RIPS ${MESES_N[mes-1]}/${anio}: HTTP ${resp.status}` });
                      setRadEvaluando(null); return;
                    }
                    const txt = await resp.text();
                    const hasRips = /ARCHIVO-USUARIOS|ARCHIVO-CONSULTAS|ARCHIVO-PROCEDIMIENTOS|ARCHIVO-URGENCIAS|ARCHIVO-MEDICAMENTOS/i.test(txt);
                    if (!hasRips) {
                      setMessage({ type: 'error', text: `Sin datos RIPS válidos para ${MESES_N[mes-1]}/${anio}.` });
                      setRadEvaluando(null); return;
                    }
                    archivos.push(new File([txt], `RIPS_${c.contrato}_${MESES_N[mes-1]}${anio}.txt`, { type: 'text/plain' }));
                  } catch (e: any) {
                    setMessage({ type: 'error', text: `Error RIPS ${MESES_N[mes-1]}: ${e.message}` });
                    setRadEvaluando(null); return;
                  }
                }
                setRadEvaluando(null);
                if (archivos.length === 0) { setMessage({ type: 'error', text: 'No se pudieron descargar los RIPS.' }); return; }
                const pFound = findPrestadorRad(c.contrato, c.nit, reg);
                if (pFound) handleLoadPrestadorMetas(pFound);
                setRegistros([]);
                const dt = new DataTransfer();
                archivos.forEach(f => dt.items.add(f));
                await processFiles(dt.files, null, null);
                setActiveTab('dashboard');
                const resumen = meses.map(({ anio, mes }) => MESES_N[mes-1]).join(', ');
                setMessage({ type: 'success', text: `RIPS cargados: ${resumen} (${REG_LABEL[reg]||reg}). Revisa el dashboard.` });
              };

              return (
                <div className="glass-panel rounded-2xl p-5 space-y-4 border border-indigo-200 dark:border-indigo-500/30 mt-4">
                  {/* Header */}
                  <div className="flex items-center justify-between flex-wrap gap-3">
                    <div className="flex items-center gap-2">
                      <Activity className="h-5 w-5 text-indigo-500" />
                      <h3 className="font-bold text-slate-800 dark:text-white">Radicación RIPS</h3>
                      {radData && (
                        <span className="text-xs text-slate-400 bg-slate-100 dark:bg-slate-700 px-2 py-0.5 rounded-full">
                          {rows.length} contratos con radicación · radicacion.vercel.app
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      {radLastFetch && <span className="text-xs text-slate-400">Actualizado: {radLastFetch}</span>}
                      <button
                        onClick={doFetchRad}
                        disabled={radFetching}
                        className="flex items-center gap-1.5 px-3 py-1.5 bg-indigo-500 hover:bg-indigo-600 disabled:opacity-50 text-white rounded-xl text-xs font-medium transition-colors"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${radFetching ? 'animate-spin' : ''}`} />
                        {radFetching ? 'Cargando...' : radData ? 'Actualizar' : 'Cargar datos'}
                      </button>
                    </div>
                  </div>

                  {/* Error */}
                  {radError && (
                    <div className="flex items-center gap-2 text-sm text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-500/10 rounded-xl p-3">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      <span>{radError}</span>
                    </div>
                  )}

                  {/* Skeleton while loading */}
                  {radFetching && !radData && (
                    <div className="space-y-2">
                      {[1,2,3].map(i => <div key={i} className="h-10 bg-slate-100 dark:bg-slate-700 rounded-xl animate-pulse" />)}
                    </div>
                  )}

                  {/* Empty */}
                  {!radFetching && radData && rows.length === 0 && (
                    <p className="text-sm text-slate-500 dark:text-slate-400 py-2">Sin radicaciones registradas desde marzo 2026.</p>
                  )}

                  {/* Prompt */}
                  {!radFetching && !radData && !radError && (
                    <p className="text-sm text-slate-500 dark:text-slate-400 py-2">Cargando datos de radicación...</p>
                  )}

                  {/* Table */}
                  {radData && rows.length > 0 && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs border-separate border-spacing-0">
                        <thead>
                          <tr>
                            <th className="text-left pb-2 pr-3 font-semibold text-slate-600 dark:text-slate-300 text-[11px]">Prestador / Contrato</th>
                            <th className="text-center pb-2 px-1 font-semibold text-slate-500 dark:text-slate-400 text-[10px]">1T<br/><span className="font-normal">Mar</span></th>
                            <th className="text-center pb-2 px-1 font-semibold text-slate-500 dark:text-slate-400 text-[10px]">2T<br/><span className="font-normal">Abr-Jun</span></th>
                            <th className="text-center pb-2 px-1 font-semibold text-slate-500 dark:text-slate-400 text-[10px]">3T<br/><span className="font-normal">Jul-Sep</span></th>
                            <th className="text-center pb-2 px-1 font-semibold text-slate-500 dark:text-slate-400 text-[10px]">4T<br/><span className="font-normal">Oct-Dic</span></th>
                            <th className="text-center pb-2 px-1 font-semibold text-slate-500 dark:text-slate-400 text-[10px]">OS<br/><span className="font-normal">E-F'27</span></th>
                            <th className="text-center pb-2 px-2 font-semibold text-slate-600 dark:text-slate-300 text-[11px]">Evaluar</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map(c => (
                            <tr key={c.contrato} className="border-b border-slate-100 dark:border-slate-700/40 hover:bg-indigo-50/40 dark:hover:bg-indigo-500/5">
                              <td className="py-2 pr-3 align-top">
                                <div className="font-semibold text-slate-800 dark:text-slate-100 leading-tight" style={{ maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.prestador || c.contrato}</div>
                                <div className="text-[9px] font-mono text-slate-400 mt-0.5">{c.contrato}</div>
                              </td>
                              {TRIMS.map(t => {
                                const stReg = c.regs.map((reg: string) => ({ reg, st: trimStatus(c.contrato, t, reg) }));
                                const hasOk = stReg.some(x => x.st === 'ok');
                                const hasParc = stReg.some(x => x.st === 'parcial');
                                return (
                                  <td key={t.id} className="text-center py-2 px-1 align-middle">
                                    {hasOk
                                      ? <span className="text-emerald-500 text-base leading-none" title="Radicación completa">✓</span>
                                      : hasParc
                                        ? <span className="text-amber-400 text-[11px]" title="Parcial">◑</span>
                                        : <span className="text-slate-200 dark:text-slate-700 text-[11px]">—</span>
                                    }
                                  </td>
                                );
                              })}
                              <td className="py-2 px-2 align-middle">
                                <div className="flex flex-col gap-1">
                                  {c.regs.map((reg: string) => {
                                    const meses = c.mesesPor(reg);
                                    if (meses.length === 0) return null;
                                    const key = `${c.contrato}|${reg}`;
                                    const cargando = radEvaluando === key;
                                    const label = REG_LABEL[reg] || reg;
                                    const ultimo = meses[meses.length - 1];
                                    return (
                                      <button
                                        key={reg}
                                        onClick={() => handleEvaluar(c, reg, meses)}
                                        disabled={!!radEvaluando}
                                        title={`Cargar RIPS ${label} — Mar hasta ${MESES_N[ultimo.mes-1]} (${meses.length} mes${meses.length!==1?'es':''})`}
                                        className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold whitespace-nowrap transition-colors ${
                                          cargando
                                            ? 'bg-indigo-100 dark:bg-indigo-500/20 text-indigo-500 animate-pulse'
                                            : reg === 'RC'
                                              ? 'bg-orange-100 dark:bg-orange-500/20 text-orange-700 dark:text-orange-400 hover:bg-orange-200'
                                              : 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-200'
                                        } disabled:opacity-50`}
                                      >
                                        {cargando
                                          ? <><RefreshCw className="h-2.5 w-2.5 animate-spin" /> Descargando...</>
                                          : <><CheckCircle2 className="h-2.5 w-2.5" /> {label}</>
                                        }
                                      </button>
                                    );
                                  })}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      <p className="text-[10px] text-slate-400 mt-3 flex gap-3">
                        <span><span className="text-emerald-500 font-bold">✓</span> Trimestre completo</span>
                        <span><span className="text-amber-400 font-bold">◑</span> Parcial</span>
                        <span><span className="text-slate-400">—</span> Sin radicación</span>
                        <span className="ml-auto">Botón "Evaluar" carga todos los RIPS desde Mar hasta el último mes radicado</span>
                      </p>
                    </div>
                  )}
                </div>
              );
            })()}

        {/* ===== ACTAS TAB ===== */}
        {activeTab === 'actas' && (
          <div className="space-y-4 animate-in fade-in duration-300">

            {/* ── Toolbar ── */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <h2 className="text-xl font-bold text-slate-800 dark:text-white flex items-center gap-2">
                  <ClipboardList className="h-5 w-5 text-indigo-500" /> Actas de Evaluación
                </h2>
                {/* Acta selector (when multiple saved) */}
                {actas.length > 1 && !inlineActa && (
                  <div className="flex gap-1 flex-wrap">
                    {actas.map((a, i) => (
                      <button key={a.id} onClick={() => setInlineActa(sanitizeActaServicios({ ...a }))}
                        className="px-2.5 py-1 rounded-lg text-xs font-mono font-medium bg-slate-100 dark:bg-slate-800 hover:bg-indigo-100 dark:hover:bg-indigo-500/20 text-slate-600 dark:text-slate-300 hover:text-indigo-700 dark:hover:text-indigo-300 transition-colors border border-slate-200 dark:border-slate-700">
                        {a.numero}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex gap-2 items-center flex-wrap">
                {inlineActa && (
                  <button onClick={() => setInlineActa(null)}
                    className="flex items-center gap-1.5 px-3 py-2 text-sm text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors">
                    <ChevronLeft className="h-4 w-4" /> Volver a lista
                  </button>
                )}
                {inlineActa && prestadores.length > 0 && (
                  <button
                    onClick={() => {
                      const p = prestadores.find(x => x.id === inlineActa.prestadorId)
                        || prestadores.find(x => x.nit === inlineActa.nit);
                      if (!p) { setMessage({ type: 'error', text: 'No se encontró el prestador de esta acta. Verifica el NIT.' }); return; }
                      const ripsPertenecenAlPrestador = detectedPrestadorId === p.id;
                      const nuevosServicios: ActaServicio[] = p.tipoContrato === 'PAI'
                        ? [{
                            tipo: 'PAI',
                            programado: p.metas.filter(m => m.active && TIPOS_PAI.includes(m.type))
                              .reduce((s, m) => s + m.monthlyGoal * scale, 0),
                            ejecutado: ripsPertenecenAlPrestador ? (chartData[0]?.ejecutado || 0) : 0
                          }]
                        : p.metas.filter(m => m.active && m.monthlyGoal > 0).map(m => ({
                            tipo: m.type,
                            programado: m.monthlyGoal * scale,
                            ejecutado: (ripsPertenecenAlPrestador && metas.find(x => x.type === m.type))
                              ? (chartData.find(c => c.name === m.type)?.ejecutado || 0) : 0
                          }));
                      setInlineActa(prev => prev ? { ...prev, servicios: nuevosServicios } : prev);
                      setMessage({ type: 'success', text: `Servicios actualizados desde ${p.nombre}.` });
                    }}
                    className="flex items-center gap-2 px-4 py-2 bg-amber-500 hover:bg-amber-600 text-white rounded-lg text-sm font-medium transition-all shadow-md shadow-amber-500/20 whitespace-nowrap">
                    ↺ Recalcular Servicios
                  </button>
                )}
                {prestadores.length > 0 && (
                  <button
                    onClick={() => {
                      const p = detectedPrestadorId ? prestadores.find(x => x.id === detectedPrestadorId) : null;
                      if (p) handleGenerarActa(p);
                      else setMessage({ type: 'error', text: 'Selecciona un prestador en el Dashboard primero.' });
                    }}
                    className="flex items-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm font-medium transition-all shadow-md shadow-indigo-500/20 whitespace-nowrap">
                    <Plus className="h-4 w-4" /> Nueva Acta
                  </button>
                )}
                {prestadores.length === 0 && (
                  <button onClick={() => { setActiveTab('mantenimiento'); setMaintTab('prestadores'); }}
                    className="flex items-center gap-2 px-4 py-2 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 rounded-lg text-sm font-medium hover:bg-slate-200 dark:hover:bg-slate-700 transition-all">
                    <Building2 className="h-4 w-4" /> Configurar Prestadores
                  </button>
                )}
              </div>
            </div>

            {/* ── Inline editor: always show a template ── */}
            {inlineActa ? (
              <ActaModal
                inline
                acta={inlineActa}
                onChange={a => setInlineActa(a)}
                onSave={handleSaveInlineActa}
                onClose={() => setInlineActa(null)}
                funcionarios={funcionarios}
                onAddFuncionario={handleAddFuncionario}
                onRemoveFuncionario={handleRemoveFuncionario}
                firmasGlobales={firmasGlobales}
                onSaveFirmaGlobal={handleSaveFirmaGlobal}
                liveTypeCount={{ ...typeCount, PAI: TIPOS_PAI.reduce((s, t) => s + (typeCount[t] || 0), 0) }}
                duplicates={duplicatesList}
                urgVinculados={urgVinculados}
              />
            ) : (
              <div className="glass-panel rounded-2xl p-12 flex flex-col items-center justify-center text-center gap-5 border-2 border-dashed border-slate-300 dark:border-slate-700">
                <ClipboardList className="h-14 w-14 text-slate-300 dark:text-slate-700" />
                <div>
                  <p className="font-bold text-slate-600 dark:text-slate-300 text-lg">Actas de Evaluación</p>
                  <p className="text-sm text-slate-400 mt-1">Genera una nueva acta o carga una ya guardada</p>
                </div>
                <div className="flex gap-3 flex-wrap justify-center">
                  <button
                    onClick={() => setInlineActa(makeBlankActa())}
                    className="flex items-center gap-2 px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-sm font-medium transition-all shadow-md shadow-indigo-500/20"
                  >
                    <Plus className="h-4 w-4" /> Abrir plantilla en blanco
                  </button>
                  {actas.length > 0 && (
                    <div className="flex gap-2 flex-wrap justify-center">
                      {actas.map(a => (
                        <button key={a.id} onClick={() => setInlineActa(sanitizeActaServicios({ ...a }))}
                          className="px-4 py-2.5 bg-slate-100 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-500/10 text-slate-700 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-400 rounded-xl text-sm font-mono font-medium transition-all border border-slate-200 dark:border-slate-700">
                          {a.numero || 'Acta sin número'}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {!inlineActa && actas.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                {actas.map(a => {
                  const cumpl = pctCumplimientoActa(a); // mismo cálculo del acta impresa
                  const color = cumpl >= 100 ? '#10b981' : cumpl >= 80 ? '#eab308' : '#ef4444';
                  return (
                    <button key={a.id} onClick={() => setInlineActa(sanitizeActaServicios({ ...a }))}
                      className="glass-panel rounded-2xl p-5 text-left shadow-lg hover:shadow-xl transition-all group hover:-translate-y-0.5 w-full">
                      <div className="flex justify-between items-start mb-3">
                        <div>
                          <p className="font-mono font-bold text-indigo-600 dark:text-indigo-400 text-sm">{a.numero}</p>
                          <p className="font-semibold text-slate-800 dark:text-white text-sm leading-tight mt-0.5">{a.empresa}</p>
                        </div>
                        <span className="text-2xl font-bold" style={{ color }}>{cumpl}%</span>
                      </div>
                      <div className="w-full bg-slate-200 dark:bg-slate-700 rounded-full h-1.5 mb-3">
                        <div className="h-1.5 rounded-full transition-all" style={{ width: `${cumpl}%`, backgroundColor: color }} />
                      </div>
                      <div className="flex flex-wrap gap-2 text-xs text-slate-500 dark:text-slate-400">
                        {a.periodoEvaluado && <span className="bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded">{a.periodoEvaluado}</span>}
                        <span className="bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded">{a.fechaActa}</span>
                        <span className="bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded">{a.servicios.length} servicios</span>
                      </div>
                      <div className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-800 flex justify-between items-center">
                        <span className="text-xs text-indigo-600 dark:text-indigo-400 font-medium group-hover:underline">
                          Ver / Editar acta →
                        </span>
                        <button onClick={e => { e.stopPropagation(); handleDeleteActa(a.id); }}
                          className="p-1 text-slate-300 hover:text-red-500 transition-colors rounded">
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

      {/* --- Acta Modal --- */}
      {showActaModal && editingActa && (
        <ActaModal
          acta={editingActa}
          onChange={setEditingActa}
          onSave={handleSaveActa}
          onClose={() => { setShowActaModal(false); setEditingActa(null); }}
          funcionarios={funcionarios}
          onAddFuncionario={handleAddFuncionario}
          onRemoveFuncionario={handleRemoveFuncionario}
          firmasGlobales={firmasGlobales}
          onSaveFirmaGlobal={handleSaveFirmaGlobal}
          liveTypeCount={{ ...typeCount, PAI: TIPOS_PAI.reduce((s, t) => s + (typeCount[t] || 0), 0) }}
          duplicates={duplicatesList}
          urgVinculados={urgVinculados}
        />
      )}

      {/* --- Oferta régimen complementario --- */}
      {ofrecerComplementario && !showPrestForm && (() => {
        const regimenActual = ofrecerComplementario.regimen;
        const regimenComp = regimenActual === 'SUBSIDIADO' ? 'CONTRIBUTIVO' : 'SUBSIDIADO';
        // Por contrato: un NIT con varios contratos necesita los dos regímenes en cada uno
        const yaExiste = prestadores.some(p => regimenDe(p) === regimenDe({ regimen: regimenComp }) &&
          revisionRegimenes.claveDe(p.nit, p.contrato, regimenDe(p)) === revisionRegimenes.claveDe(ofrecerComplementario.nit, ofrecerComplementario.contrato, regimenDe(p)));
        if (yaExiste) { setOfrecerComplementario(null); return null; }
        return (
          <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm animate-in fade-in">
            <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-full max-w-md border border-slate-200 dark:border-slate-800 p-6 space-y-4">
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-xl bg-indigo-100 dark:bg-indigo-900/40">
                  <Building2 className="h-5 w-5 text-indigo-600 dark:text-indigo-400" />
                </div>
                <div>
                  <p className="font-bold text-slate-800 dark:text-white text-sm">¿Agregar régimen {regimenComp}?</p>
                  <p className="text-xs text-slate-500 mt-0.5">{ofrecerComplementario.nombre}</p>
                </div>
              </div>
              <p className="text-xs text-slate-500">
                El prestador fue creado como <strong>{regimenActual}</strong>. ¿Deseas registrar también el contrato <strong>{regimenComp}</strong> con los mismos datos?
              </p>
              <div className="flex gap-2 justify-end">
                <button
                  onClick={() => setOfrecerComplementario(null)}
                  className="px-4 py-2 text-sm text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 transition-colors"
                >No, gracias</button>
                <button
                  onClick={() => {
                    // Las metas del otro régimen son distintas: se recuperan de sus actas o quedan en cero
                    const fComp = revisionRegimenes.porClave[revisionRegimenes.claveDe(ofrecerComplementario.nit, ofrecerComplementario.contrato, regimenDe({ regimen: regimenComp }))];
                    setOfrecerComplementario(null);
                    if (fComp) { abrirCrearRegimen(fComp); return; }
                    setPrestForm({ ...ofrecerComplementario, regimen: regimenComp, contrato: limpiarContrato(ofrecerComplementario.contrato),
                      metas: (ofrecerComplementario.metas || []).map(m => ({ ...m, monthlyGoal: 0, renuencias: 0 })) });
                    setEditPrest(null);
                    setShowPrestForm(true);
                  }}
                  className="px-4 py-2 text-sm font-bold bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl transition-colors"
                >Sí, crear {regimenComp}</button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* --- Cada contrato con sus dos regímenes (v2.33) --- */}
      {showRegimenes && (() => {
        const rv = revisionRegimenes;
        const q = regFiltro.trim().toLowerCase();
        const coincide = (txt: string) => !q || txt.toLowerCase().includes(q);
        const filas = rv.faltantes.filter(f => coincide(`${f.nombre} ${f.nit} ${f.contrato}`));
        const validas = filas.filter(f => !problemaFaltante(f));
        const sel = regSel ?? new Set(validas.map(f => f.clave));
        const marcadas = validas.filter(f => sel.has(f.clave));
        const toggle = (k: string) => { const n = new Set(sel); if (n.has(k)) n.delete(k); else n.add(k); setRegSel(n); };
        const todas = validas.length > 0 && marcadas.length === validas.length;
        const radDe = (f: FaltanteRegimen): { texto: string; n: number } | null => {
          if (!radData) return null;
          const cons: any[] = radData.contratos || [];
          const rc = cons.find(c => normContrato(c.contrato) === normContrato(f.contrato))
            || cons.find(c => normNit(c.nit) === normNit(f.nit) && firmaContrato(c.contrato) === firmaContrato(f.contrato));
          if (!rc) return { texto: 'no está en radicación', n: 0 };
          const meses = radIndiceMeses[`${normContrato(rc.contrato)}|${f.regimen === 'CONTRIBUTIVO' ? 'RC' : 'RS'}`];
          const n = meses ? MESES_CICLO.filter(({ anio, mes }) => meses.has(mesClave(anio, mes))).length : 0;
          return { texto: n ? `${n} mes${n === 1 ? '' : 'es'} radicado${n === 1 ? '' : 's'}` : 'sin radicaciones', n };
        };
        const escritos = rv.escritosDistinto.filter(e => coincide(`${e.nombre} ${e.nit} ${e.registros.map(p => p.contrato).join(' ')}`));
        const dups = rv.duplicados.filter(d => coincide(`${d.nombre} ${d.nit} ${d.registros.map(p => p.contrato).join(' ')}`));
        const sinC = rv.sinContrato.filter(p => coincide(`${p.nombre} ${p.nit}`));
        const soloA = rv.soloActas.filter(f => coincide(`${f.nombre} ${f.nit} ${f.contrato}`));
        const actasDeReg = (p: Prestador) => actas.filter(a => a.prestadorId === p.id).length;
        const regChip = (r: Regimen, punteado = false) => (
          <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${punteado ? 'border border-dashed ' : ''}${r === 'CONTRIBUTIVO'
            ? 'bg-orange-100 text-orange-600 dark:bg-orange-500/20 dark:text-orange-400 border-orange-300'
            : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400 border-emerald-300'}`}>{r === 'CONTRIBUTIVO' ? 'C' : 'S'}</span>
        );
        return (
          <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm" onClick={() => setShowRegimenes(false)}>
            <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-full max-w-6xl max-h-[88vh] flex flex-col border border-slate-200 dark:border-slate-800" onClick={e => e.stopPropagation()}>
              <div className="flex justify-between items-start gap-4 p-5 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <h2 className="text-lg font-bold text-slate-800 dark:text-white">Cada contrato con sus dos regímenes</h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Contratos registrados: <strong>{rv.totalContratos}</strong> · con Subsidiado y Contributivo: <strong className="text-emerald-600 dark:text-emerald-400">{rv.completos}</strong> ·
                    les falta uno: <strong className="text-amber-600 dark:text-amber-400">{rv.faltantes.length}</strong> ({rv.faltantes.filter(f => f.regimen === 'SUBSIDIADO').length} sin Subsidiado, {rv.faltantes.filter(f => f.regimen === 'CONTRIBUTIVO').length} sin Contributivo)
                  </p>
                  <p className="text-[11px] text-slate-400 mt-1">
                    Cada régimen es un registro aparte con sus propias metas. Las metas del régimen que falta se recuperan de <strong>sus</strong> actas
                    (programado ÷ meses del período); si no tiene actas quedan en 0 para digitarlas. Nunca se copian del otro régimen.
                  </p>
                </div>
                <button onClick={() => setShowRegimenes(false)} className="p-2 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg"><X className="h-5 w-5 text-slate-500" /></button>
              </div>
              <div className="flex flex-wrap items-center gap-3 px-5 py-2 border-b border-slate-100 dark:border-slate-800">
                <input value={regFiltro} onChange={e => setRegFiltro(e.target.value)} placeholder="Filtrar por prestador, NIT o contrato…"
                  className="flex-1 min-w-[220px] text-xs px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 outline-none" />
                {isAdmin && validas.length > 0 && (
                  <button onClick={() => crearRegimenesFaltantes(marcadas)} disabled={marcadas.length === 0}
                    className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white disabled:opacity-40">
                    {marcadas.length === 1 ? 'Crear el registro marcado' : `Crear los ${marcadas.length} registros marcados`}
                  </button>
                )}
              </div>
              <div className="flex-1 overflow-y-auto custom-scroll p-4 space-y-4">
                {escritos.length > 0 && (
                  <div className="rounded-xl border border-sky-200 dark:border-sky-500/30 bg-sky-50 dark:bg-sky-500/10 p-3">
                    <p className="text-xs font-semibold text-sky-800 dark:text-sky-300 mb-1.5">Mismo contrato escrito distinto entre registros (déjelo idéntico para que cada régimen tome sus metas):</p>
                    <div className="space-y-1.5">
                      {escritos.map(e => {
                        const variantes: string[] = Array.from(new Set<string>(e.registros.map(p => limpiarContrato(p.contrato))));
                        const enRad = variantes.find(v => (radData?.contratos || []).some((c: any) => normContrato(c.contrato) === normContrato(v)));
                        return (
                          <div key={e.registros.map(p => p.id).join('-')} className="text-[11px] text-slate-700 dark:text-slate-200 flex flex-wrap items-center gap-1.5">
                            <span className="font-medium">{e.nombre}</span>
                            {e.registros.map(p => <span key={p.id} className="font-mono px-1.5 py-0.5 rounded bg-white dark:bg-slate-900 border border-sky-200 dark:border-sky-500/30">{p.contrato} {regChip(regimenDe(p))}</span>)}
                            {isAdmin && variantes.map(v => (
                              <button key={v} onClick={() => unificarContrato(e.registros, v)}
                                className="px-1.5 py-0.5 rounded bg-white dark:bg-slate-800 border border-sky-400 font-mono font-semibold text-sky-700 dark:text-sky-300 hover:bg-sky-100">
                                Usar {v}{v === enRad ? ' ✓ radicación' : ''}
                              </button>
                            ))}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
                {dups.length > 0 && (
                  <div className="rounded-xl border border-red-200 dark:border-red-500/30 bg-red-50 dark:bg-red-500/10 p-3">
                    <p className="text-xs font-semibold text-red-800 dark:text-red-300 mb-1.5">Registros repetidos: el mismo contrato y régimen está dos veces. Deje uno (sus actas pasan solas al que queda).</p>
                    <div className="space-y-1.5">
                      {dups.map(d => (
                        <div key={d.registros.map(p => p.id).join('-')} className="text-[11px] text-slate-700 dark:text-slate-200 flex flex-wrap items-center gap-1.5">
                          <span className="font-medium">{d.nombre}</span>{regChip(d.regimen)}
                          {d.registros.map(p => (
                            <span key={p.id} className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white dark:bg-slate-900 border border-red-200 dark:border-red-500/30">
                              <span className="font-mono">{p.contrato}</span>
                              <span className="text-slate-400">· creado {fechaDeId(p.id)} · {(p.metas || []).filter(m => m.monthlyGoal > 0).length} metas · {actasDeReg(p)} actas</span>
                              {isAdmin && <button onClick={() => handleDeletePrestador(p.id)} className="ml-0.5 text-red-500 hover:text-red-700" title="Eliminar este registro"><Trash2 className="h-3 w-3" /></button>}
                            </span>
                          ))}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                <table className="w-full text-xs">
                  <thead className="text-slate-500 dark:text-slate-400 text-left sticky top-0 bg-white dark:bg-slate-900 z-10">
                    <tr>
                      <th className="py-1.5 pr-2 w-6">
                        {isAdmin && validas.length > 0 && (
                          <input type="checkbox" checked={todas} title="Marcar o desmarcar todos"
                            ref={el => { if (el) el.indeterminate = marcadas.length > 0 && !todas; }}
                            onChange={() => setRegSel(todas ? new Set() : new Set(validas.map(f => f.clave)))} />
                        )}
                      </th>
                      <th className="py-1.5 pr-2">Prestador / contrato</th>
                      <th className="py-1.5 pr-2">Tiene</th>
                      <th className="py-1.5 pr-2">Falta</th>
                      <th className="py-1.5 pr-2">Metas para el régimen que falta</th>
                      <th className="py-1.5 pr-2">Radicación de ese régimen</th>
                      <th className="py-1.5"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filas.map(f => {
                      const problema = problemaFaltante(f);
                      const rad = radDe(f);
                      return (
                        <tr key={f.clave} className="align-top text-slate-600 dark:text-slate-300">
                          <td className="py-1.5 pr-2">
                            {isAdmin && !problema && <input type="checkbox" checked={sel.has(f.clave)} onChange={() => toggle(f.clave)} />}
                          </td>
                          <td className="py-1.5 pr-2">
                            <div className="font-medium text-slate-700 dark:text-slate-200">{f.nombre}</div>
                            <div className="font-mono text-[10px] text-slate-400">{f.contrato || 'sin contrato'} · NIT {f.nit}{f.base?.tipoContrato ? ` · ${f.base.tipoContrato}` : ''}</div>
                          </td>
                          <td className="py-1.5 pr-2">{regChip(f.regimen === 'CONTRIBUTIVO' ? 'SUBSIDIADO' : 'CONTRIBUTIVO')}</td>
                          <td className="py-1.5 pr-2">{regChip(f.regimen, true)}</td>
                          <td className="py-1.5 pr-2">
                            {problema
                              ? <span className="text-red-600 dark:text-red-400">{problema}</span>
                              : f.propuesta.fuente
                                ? <span className="text-emerald-700 dark:text-emerald-400">desde {f.propuesta.fuente}{f.propuesta.aviso && <span className="block text-amber-700 dark:text-amber-400">⚠ {f.propuesta.aviso}</span>}</span>
                                : <span className="text-amber-700 dark:text-amber-400">{f.propuesta.aviso || 'Sin actas de este régimen: en 0 para digitar'}</span>}
                          </td>
                          <td className="py-1.5 pr-2">
                            {rad ? <span className={rad.n ? 'text-slate-700 dark:text-slate-200' : 'text-slate-400'}>{rad.texto}</span> : <span className="text-slate-400">—</span>}
                          </td>
                          <td className="py-1.5 text-right whitespace-nowrap">
                            {isAdmin && (problema
                              ? (f.base && <button onClick={() => abrirEditarPrestador(f.base!)} className="px-2 py-0.5 rounded border border-slate-300 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800">Editar registro</button>)
                              : <button onClick={() => abrirCrearRegimen(f)} className="px-2 py-0.5 rounded bg-amber-500 hover:bg-amber-600 text-white font-medium">Crear {f.regimen === 'CONTRIBUTIVO' ? 'Contributivo' : 'Subsidiado'}</button>)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {filas.length === 0 && (
                  <p className="text-sm text-emerald-600 dark:text-emerald-400 text-center py-6">
                    {q ? 'Sin resultados para el filtro.' : '✓ Todos los contratos tienen sus dos regímenes.'}
                  </p>
                )}
                {soloA.length > 0 && (
                  <div className="rounded-xl border border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/10 p-3">
                    <p className="text-xs font-semibold text-amber-800 dark:text-amber-300 mb-1.5">Contratos con actas pero sin ningún registro en la app:</p>
                    <div className="flex flex-wrap gap-1.5">
                      {soloA.map(f => (
                        <span key={f.clave} className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-500/30 text-slate-700 dark:text-slate-200">
                          <span className="font-mono">{f.contrato}</span> {regChip(f.regimen)} · {f.nombre} · {f.actas.length} acta{f.actas.length !== 1 ? 's' : ''}
                          {isAdmin && <button onClick={() => abrirCrearRegimen(f)} className="ml-1 px-1.5 rounded bg-amber-500 text-white">Crear</button>}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                {sinC.length > 0 && (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3">
                    <p className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">Registros sin número de contrato (no se pueden emparejar; edítelos):</p>
                    <div className="flex flex-wrap gap-1.5">
                      {sinC.map(p => (
                        <span key={p.id} className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                          {p.nombre} · NIT {p.nit} {regChip(regimenDe(p))}
                          {isAdmin && <button onClick={() => abrirEditarPrestador(p)} className="ml-1 text-indigo-600 dark:text-indigo-400" title="Editar"><Pencil className="h-3 w-3" /></button>}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* --- Validación: prestadores de la app vs radicación --- */}
      {showValidacion && validacion && (() => {
        const MES_L = ['E','F','M','A','M','J','J','A','S','O','N','D'];
        const MES_N = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];
        const q = valFiltro.trim().toLowerCase();
        const coincide = (txt: string) => !q || txt.toLowerCase().includes(q);
        const filas = validacion.filas
          .filter(f => coincide(`${f.p.nombre} ${f.p.nit} ${f.p.contrato} ${f.rc?.contrato || ''}`))
          .filter(f => !valSoloProblemas || f.problemas.length > 0)
          .sort((a, b) => b.problemas.length - a.problemas.length || String(a.p.nombre).localeCompare(String(b.p.nombre)));
        const conProblemas = validacion.filas.filter(f => f.problemas.length > 0).length;
        const faltantes = validacion.faltantes.filter(({ c }) => coincide(`${c.prestador} ${c.nit} ${c.contrato}`));
        return (
          <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm" onClick={() => setShowValidacion(false)}>
            <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-full max-w-6xl max-h-[88vh] flex flex-col border border-slate-200 dark:border-slate-800" onClick={e => e.stopPropagation()}>
              <div className="flex justify-between items-start gap-4 p-5 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <h2 className="text-lg font-bold text-slate-800 dark:text-white">Prestadores creados vs. lo radicado</h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Registros en la app: <strong>{validacion.filas.length}</strong> · con observaciones: <strong>{conProblemas}</strong> ·
                    contratos radicados sin registro en la app: <strong>{validacion.faltantes.length}</strong> · datos de radicación: {radLastFetch || '—'}
                  </p>
                  {revisionRegimenes.faltantes.length > 0 && (
                    <p className="text-xs text-amber-700 dark:text-amber-400 mt-1">
                      {revisionRegimenes.faltantes.length} contrato{revisionRegimenes.faltantes.length !== 1 ? 's' : ''} de la app sin sus dos regímenes ·{' '}
                      <button onClick={() => { setShowValidacion(false); setShowRegimenes(true); }} className="underline font-semibold">Revisar y crear</button>
                    </p>
                  )}
                  <p className="text-[11px] text-slate-400 mt-1">
                    Meses = mes de <strong>atención</strong> (la factura de cada mes trae las atenciones del mes anterior).
                    ✓ radicado · 0 radicado en cero · · sin radicar. Trimestre: verde = tiene acta, azul = listo para evaluar, gris = incompleto.
                  </p>
                </div>
                <button onClick={() => setShowValidacion(false)} className="p-2 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg"><X className="h-5 w-5 text-slate-500" /></button>
              </div>
              <div className="flex flex-wrap items-center gap-3 px-5 py-2 border-b border-slate-100 dark:border-slate-800">
                <input value={valFiltro} onChange={e => setValFiltro(e.target.value)} placeholder="Filtrar por prestador, NIT o contrato…"
                  className="flex-1 min-w-[220px] text-xs px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 outline-none" />
                <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                  <input type="checkbox" checked={valSoloProblemas} onChange={e => setValSoloProblemas(e.target.checked)} /> Solo con observaciones
                </label>
              </div>
              <div className="flex-1 overflow-y-auto custom-scroll p-4 space-y-4">
                {faltantes.length > 0 && (
                  <div className="rounded-xl border border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/10 p-3">
                    <p className="text-xs font-semibold text-amber-800 dark:text-amber-300 mb-1.5">Radicados con datos, pero sin registro en la app (crear con "+ Contrato" con este número y régimen):</p>
                    <div className="flex flex-wrap gap-1.5">
                      {faltantes.map(({ c, reg }) => (
                        <span key={c.contrato + reg} className="text-[11px] px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-500/30 text-slate-700 dark:text-slate-200">
                          <span className="font-mono">{c.contrato}</span> · {reg === 'RC' ? 'Contributivo' : 'Subsidiado'} · {c.prestador}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                <table className="w-full text-xs">
                  <thead className="text-slate-500 dark:text-slate-400 text-left sticky top-0 bg-white dark:bg-slate-900 z-10">
                    <tr>
                      <th className="py-1.5 pr-2">Prestador / contrato en la app</th>
                      <th className="py-1.5 pr-2">Régimen</th>
                      <th className="py-1.5 pr-2">Meses de atención radicados (mar 2026 – feb 2027)</th>
                      <th className="py-1.5 pr-2">Trimestres</th>
                      <th className="py-1.5">Observaciones</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filas.map(({ p, regLabel, rc, problemas, meses, trims }) => (
                      <tr key={p.id} className="align-top text-slate-600 dark:text-slate-300">
                        <td className="py-1.5 pr-2">
                          <div className="font-medium text-slate-700 dark:text-slate-200">{p.nombre}</div>
                          <div className="font-mono text-[10px] text-slate-400">{p.contrato} · NIT {p.nit}</div>
                        </td>
                        <td className="py-1.5 pr-2">
                          <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${regLabel === 'CONTRIBUTIVO' ? 'bg-orange-100 text-orange-600 dark:bg-orange-500/20 dark:text-orange-400' : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400'}`}>
                            {regLabel === 'CONTRIBUTIVO' ? 'C' : 'S'}
                          </span>
                        </td>
                        <td className="py-1.5 pr-2">
                          {rc ? (
                            <div className="flex gap-0.5">
                              {meses.map((e, i) => (
                                <span key={i} title={`${MES_N[MESES_CICLO[i].mes - 1]} ${MESES_CICLO[i].anio}: ${e === 'ok' ? 'radicado' : e === 'en_cero' ? 'radicado en cero' : 'sin radicar'}`}
                                  className={`w-5 h-5 flex flex-col items-center justify-center rounded text-[8px] leading-none ${e === 'ok'
                                    ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                                    : e === 'en_cero' ? 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
                                    : 'bg-slate-100 text-slate-400 dark:bg-slate-800'}`}>
                                  <span>{MES_L[MESES_CICLO[i].mes - 1]}</span><span className="font-bold">{e === 'ok' ? '✓' : e === 'en_cero' ? '0' : '·'}</span>
                                </span>
                              ))}
                            </div>
                          ) : <span className="text-slate-400">—</span>}
                        </td>
                        <td className="py-1.5 pr-2">
                          <div className="flex flex-wrap gap-0.5">
                            {trims.filter(x => x.acta || x.completo).map(({ t, completo, acta }) => (
                              <span key={t.id} title={acta ? `Acta ${acta.numero}` : 'Listo para evaluar'}
                                className={`text-[9px] font-bold px-1 py-0.5 rounded ${acta ? 'bg-emerald-500 text-white' : completo ? 'bg-indigo-500 text-white' : 'bg-slate-200 text-slate-500'}`}>{t.label}</span>
                            ))}
                          </div>
                        </td>
                        <td className="py-1.5">
                          {problemas.length === 0
                            ? <span className="text-emerald-600 dark:text-emerald-400">✓ Coincide</span>
                            : problemas.map((x, i) => <div key={i} className="text-amber-700 dark:text-amber-400">• {x}</div>)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {filas.length === 0 && <p className="text-sm text-slate-500 text-center py-6">{valSoloProblemas ? 'Ningún registro con observaciones.' : 'Sin resultados.'}</p>}
                {validacion.sinPrestador.length > 0 && !q && (
                  <details className="text-xs text-slate-500">
                    <summary className="cursor-pointer">Contratos de radicación cuyo NIT no está en la app ({validacion.sinPrestador.length})</summary>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {validacion.sinPrestador.map((c: any) => <span key={c.contrato} className="font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800">{c.contrato} · {c.prestador}</span>)}
                    </div>
                  </details>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* --- Auditoría de limpieza de actas --- */}
      {showLimpieza && limpieza && (() => {
        const nHist = limpieza.eliminadas.filter(e => e.historica).length;
        const nReal = limpieza.eliminadas.length - nHist;
        return (
          <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm" onClick={() => setShowLimpieza(false)}>
            <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-full max-w-5xl max-h-[85vh] flex flex-col border border-slate-200 dark:border-slate-800" onClick={e => e.stopPropagation()}>
              <div className="flex justify-between items-start gap-4 p-5 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <h2 className="text-lg font-bold text-slate-800 dark:text-white">Actas quitadas por la limpieza de repetidas</h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Respaldo de este navegador: <strong>{limpieza.respaldo}</strong> actas · Actuales: <strong>{actas.length}</strong> ·
                    Quitadas: <strong>{limpieza.eliminadas.length}</strong> (<strong>{nHist}</strong> históricas HIST-… sin servicios, <strong>{nReal}</strong> reales).
                  </p>
                  <p className="text-[11px] text-slate-400 mt-1">Cada fila repetía el mismo contrato, régimen y meses de otra acta que se conservó. Las reales se pueden recuperar.</p>
                </div>
                <button onClick={() => setShowLimpieza(false)} className="p-2 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg"><X className="h-5 w-5 text-slate-500" /></button>
              </div>
              <div className="flex-1 overflow-y-auto custom-scroll p-4">
                {limpieza.eliminadas.length === 0 ? (
                  <p className="text-sm text-slate-500 text-center py-8">El respaldo de este navegador no tiene actas que falten en las actuales.</p>
                ) : (
                  <table className="w-full text-xs">
                    <thead className="text-slate-500 dark:text-slate-400 text-left sticky top-0 bg-white dark:bg-slate-900">
                      <tr>
                        <th className="py-1.5 pr-2">Acta quitada</th><th className="py-1.5 pr-2">Contrato</th><th className="py-1.5 pr-2">Régimen</th>
                        <th className="py-1.5 pr-2">Período</th><th className="py-1.5 pr-2 text-right">%</th><th className="py-1.5 pr-2">Se conservó</th><th className="py-1.5"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {limpieza.eliminadas.map(({ acta, historica, conservada }) => (
                        <tr key={acta.id} className="text-slate-600 dark:text-slate-300">
                          <td className="py-1 pr-2 font-mono">{acta.numero}{historica && <span className="ml-1 text-[10px] italic text-slate-400">histórica</span>}</td>
                          <td className="py-1 pr-2 font-mono">{acta.contrato}</td>
                          <td className="py-1 pr-2">{(acta.regimen || 'SUBSIDIADO').toUpperCase()}</td>
                          <td className="py-1 pr-2">{acta.periodoEvaluado}</td>
                          <td className="py-1 pr-2 text-right">{historica ? '—' : `${pctActa(acta)}%`}</td>
                          <td className="py-1 pr-2">
                            {conservada
                              ? <span className="font-mono">{conservada.numero} <span className="text-slate-400">({esActaHistorica(conservada) ? 'histórica' : `${pctActa(conservada)}%`})</span></span>
                              : <span className="text-amber-600">sin equivalente (borrada a mano o en otro equipo)</span>}
                          </td>
                          <td className="py-1 text-right">
                            {!historica && (
                              <button onClick={() => recuperarActa(acta)}
                                className="px-2 py-0.5 rounded bg-indigo-50 dark:bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-500/30 hover:bg-indigo-100">
                                Recuperar
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* --- Prestador Form Modal --- */}
      {showPrestForm && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm animate-in fade-in">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col border border-slate-200 dark:border-slate-800">
            <div className="flex justify-between items-center p-6 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-xl font-bold flex items-center gap-2 text-slate-800 dark:text-white">
                <Building2 className="h-5 w-5 text-indigo-500" />
                {editPrest ? 'Editar Prestador' : 'Nuevo Prestador'}
              </h2>
              <button onClick={() => { setShowPrestForm(false); setEditPrest(null); }} className="p-2 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors">
                <X className="h-5 w-5 text-slate-500" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto custom-scroll p-6 space-y-5">
              {prestFormNota && !editPrest && (
                <div className={`text-xs rounded-lg px-3 py-2 border ${prestFormNota.tipo === 'aviso'
                  ? 'bg-amber-50 dark:bg-amber-500/10 border-amber-200 dark:border-amber-500/30 text-amber-800 dark:text-amber-300'
                  : 'bg-sky-50 dark:bg-sky-500/10 border-sky-200 dark:border-sky-500/30 text-sky-800 dark:text-sky-300'}`}>
                  <strong>Régimen que le faltaba al contrato.</strong> {prestFormNota.texto}
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {([
                  { key: 'nombre',       label: 'Nombre del Prestador',       placeholder: 'Hospital San José...',       full: true },
                  { key: 'nit',          label: 'NIT',                         placeholder: '900123456-1',                full: false },
                  { key: 'departamento', label: 'Departamento',                placeholder: 'Cesar',                      full: false },
                  { key: 'municipio',    label: 'Municipio',                   placeholder: 'Valledupar',                 full: false },
                  { key: 'contrato',     label: 'N° de Contrato',              placeholder: '20570-093-AS',               full: false },
                  { key: 'vigencia',     label: 'Vigencia del Contrato',       placeholder: '01/01/2025 - 31/12/2025',    full: false },
                  { key: 'repLegalIPS',  label: 'Representante Legal IPS',     placeholder: 'Nombre completo',            full: true },
                ] as {key: keyof Omit<Prestador,'id'|'metas'>, label: string, placeholder: string, full: boolean}[]).map(({ key, label, placeholder, full }) => (
                  <div key={key} className={full ? 'sm:col-span-2' : ''}>
                    <label className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wide block mb-1">{label}</label>
                    <input
                      type="text"
                      placeholder={key === 'contrato' ? 'ASB-20001-2026-04' : placeholder}
                      value={prestForm[key] as string}
                      onChange={e => setPrestForm(prev => ({ ...prev, [key]: e.target.value }))}
                      className="w-full bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500/50 outline-none transition-all"
                    />
                    {key === 'contrato' && String(prestForm.contrato || '').trim() !== '' && (() => {
                      const limpio = limpiarContrato(prestForm.contrato);
                      const avisos = validarContratoPrestador({ ...prestForm, contrato: limpio }, editPrest?.id ?? null);
                      return (
                        <div className="mt-1 space-y-1">
                          {limpio !== String(prestForm.contrato || '').trim() && (
                            <p className="text-[11px] text-slate-500">Se guardará como <strong className="font-mono">{limpio}</strong></p>
                          )}
                          {avisos.map((a, i) => (
                            <div key={i} className={`text-[11px] rounded-md px-2 py-1 border ${a.tipo === 'error'
                              ? 'bg-red-50 dark:bg-red-500/10 border-red-200 dark:border-red-500/30 text-red-700 dark:text-red-300'
                              : a.tipo === 'aviso'
                                ? 'bg-amber-50 dark:bg-amber-500/10 border-amber-200 dark:border-amber-500/30 text-amber-800 dark:text-amber-300'
                                : 'bg-sky-50 dark:bg-sky-500/10 border-sky-200 dark:border-sky-500/30 text-sky-700 dark:text-sky-300'}`}>
                              {a.texto}
                              {(a.sugerencias || []).map(sg => (
                                <button key={sg} type="button" onClick={() => setPrestForm(prev => ({ ...prev, contrato: sg }))}
                                  className="ml-1.5 px-1.5 py-0.5 rounded bg-white dark:bg-slate-800 border border-current font-mono font-semibold hover:opacity-80">
                                  Usar {sg}
                                </button>
                              ))}
                            </div>
                          ))}
                          {avisos.length === 0 && radData && (
                            <p className="text-[11px] text-emerald-600 dark:text-emerald-400">✓ Coincide con radicación</p>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                ))}
                <div>
                  <label className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wide block mb-1">Régimen</label>
                  <select
                    value={prestForm.regimen || 'SUBSIDIADO'}
                    onChange={e => setPrestForm(prev => ({ ...prev, regimen: e.target.value }))}
                    className="w-full bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500/50 outline-none transition-all"
                  >
                    <option value="SUBSIDIADO">SUBSIDIADO</option>
                    <option value="CONTRIBUTIVO">CONTRIBUTIVO</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Tipo de Contrato</label>
                  <select
                    value={prestForm.tipoContrato || 'ASISTENCIAL'}
                    onChange={e => {
                      const tipo = e.target.value as 'ASISTENCIAL' | 'ESPECIALIDADES' | 'CAPITA AMPLIADA' | 'PAI';
                      const lista = tipo === 'ESPECIALIDADES' ? TIPOS_ESPECIALIDADES : tipo === 'CAPITA AMPLIADA' ? TIPOS_CAPITA_AMPLIADA : tipo === 'PAI' ? TIPOS_PAI : TIPOS_ASISTENCIAL;
                      const savedMap = new Map((prestForm.metas || []).map(m => [m.type, m]));
                      const newMetas = lista.map(t => savedMap.get(t) ?? { type: t, monthlyGoal: 0, active: true });
                      setPrestForm(f => ({ ...f, tipoContrato: tipo, metas: newMetas }));
                    }}
                    className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-800"
                  >
                    <option value="ASISTENCIAL">ASISTENCIAL</option>
                    <option value="ESPECIALIDADES">ESPECIALIDADES</option>
                    <option value="CAPITA AMPLIADA">CAPITA AMPLIADA</option>
                    <option value="PAI">PAI</option>
                  </select>
                </div>
              </div>

              <div>
                <h3 className={`text-sm font-semibold mb-3 flex items-center gap-2 ${(prestForm.tipoContrato || 'ASISTENCIAL') === 'ESPECIALIDADES' ? 'text-purple-700 dark:text-purple-300' : (prestForm.tipoContrato || 'ASISTENCIAL') === 'CAPITA AMPLIADA' ? 'text-emerald-700 dark:text-emerald-300' : (prestForm.tipoContrato || 'ASISTENCIAL') === 'PAI' ? 'text-orange-700 dark:text-orange-300' : 'text-slate-700 dark:text-slate-300'}`}>
                  <TrendingUp className={`h-4 w-4 ${(prestForm.tipoContrato || 'ASISTENCIAL') === 'ESPECIALIDADES' ? 'text-purple-500' : (prestForm.tipoContrato || 'ASISTENCIAL') === 'CAPITA AMPLIADA' ? 'text-emerald-500' : (prestForm.tipoContrato || 'ASISTENCIAL') === 'PAI' ? 'text-orange-500' : 'text-indigo-500'}`} />
                  Metas Mensuales — {(prestForm.tipoContrato || 'ASISTENCIAL') === 'ESPECIALIDADES' ? 'Especialidades' : (prestForm.tipoContrato || 'ASISTENCIAL') === 'CAPITA AMPLIADA' ? 'Cápita Ampliada' : (prestForm.tipoContrato || 'ASISTENCIAL') === 'PAI' ? 'PAI — Biológicos' : 'Servicios Asistenciales'}
                </h3>
                <div className="border border-slate-200 dark:border-slate-700 rounded-xl overflow-hidden">
                  <table className="w-full text-sm">
                    <thead className={`text-xs uppercase text-slate-500 dark:text-slate-400 ${(prestForm.tipoContrato || 'ASISTENCIAL') === 'ESPECIALIDADES' ? 'bg-purple-50 dark:bg-purple-950/30' : (prestForm.tipoContrato || 'ASISTENCIAL') === 'CAPITA AMPLIADA' ? 'bg-emerald-50 dark:bg-emerald-950/30' : (prestForm.tipoContrato || 'ASISTENCIAL') === 'PAI' ? 'bg-orange-50 dark:bg-orange-950/30' : 'bg-slate-100/80 dark:bg-slate-950/60'}`}>
                      <tr>
                        <th className="px-4 py-2 text-left">Servicio</th>
                        <th className="px-4 py-2 text-center w-40">Estado</th>
                        <th className="px-4 py-2 text-right w-32">Meta Mensual</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                      {prestForm.metas.filter(m =>
                        (prestForm.tipoContrato || 'ASISTENCIAL') === 'ESPECIALIDADES'
                          ? TIPOS_ESPECIALIDADES.includes(m.type)
                          : (prestForm.tipoContrato || 'ASISTENCIAL') === 'CAPITA AMPLIADA'
                          ? TIPOS_CAPITA_AMPLIADA.includes(m.type)
                          : (prestForm.tipoContrato || 'ASISTENCIAL') === 'PAI'
                          ? TIPOS_PAI.includes(m.type)
                          : TIPOS_ASISTENCIAL.includes(m.type)
                      ).map((m, _) => {
                        const idx = prestForm.metas.findIndex(x => x.type === m.type);
                        return ({ ...m, _idx: idx });
                      }).map((m: any) => { const idx = m._idx; return (
                        <tr key={idx} className={`transition-colors ${m.active ? 'hover:bg-slate-50 dark:hover:bg-slate-800/30' : 'bg-slate-50/60 dark:bg-slate-950/40 opacity-60'}`}>
                          <td className="px-4 py-2 text-slate-700 dark:text-slate-300 text-xs">{m.type}</td>
                          <td className="px-4 py-2 text-center">
                            <button
                              type="button"
                              onClick={() => {
                                const newMetas = [...prestForm.metas];
                                const wasActive = newMetas[idx].active;
                                newMetas[idx] = { ...newMetas[idx], active: !wasActive, monthlyGoal: wasActive ? 0 : newMetas[idx].monthlyGoal };
                                setPrestForm(prev => ({ ...prev, metas: newMetas }));
                              }}
                              className={`px-2.5 py-1 rounded-full text-[10px] font-bold transition-all border ${
                                m.active
                                  ? 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/30 hover:bg-emerald-200'
                                  : 'bg-slate-100 dark:bg-slate-800 text-slate-400 border-slate-200 dark:border-slate-700 hover:bg-slate-200'
                              }`}
                            >
                              {m.active ? '✓ CONTRATADO' : '✗ NO CONTRATADO'}
                            </button>
                          </td>
                          <td className="px-4 py-2 text-right">
                            {m.active ? (
                              <input
                                type="number"
                                min="0"
                                value={m.monthlyGoal}
                                onChange={e => {
                                  const newMetas = [...prestForm.metas];
                                  newMetas[idx] = { ...newMetas[idx], monthlyGoal: Number(e.target.value) };
                                  setPrestForm(prev => ({ ...prev, metas: newMetas }));
                                }}
                                className="w-24 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md px-2 py-1 text-right text-xs font-mono text-emerald-600 dark:text-emerald-400 focus:ring-1 focus:ring-indigo-500 outline-none"
                              />
                            ) : (
                              <span className="text-xs text-slate-400 italic">—</span>
                            )}
                          </td>
                        </tr>
                      )})}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
            <div className="p-4 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-3 bg-slate-50/50 dark:bg-slate-900/50 rounded-b-2xl">
              <button
                onClick={() => { setShowPrestForm(false); setEditPrest(null); }}
                className="px-4 py-2 text-sm text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
              >
                Cancelar
              </button>
              <button
                onClick={handleSavePrestador}
                disabled={!prestForm.nombre.trim() || !prestForm.nit.trim()}
                className="px-6 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium rounded-lg transition-all shadow-md shadow-indigo-500/20 disabled:opacity-50"
              >
                {editPrest ? 'Actualizar' : 'Guardar'} Prestador
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===== REPORTES TAB ===== */}
      {activeTab === 'reportes' && (
        <div className="animate-in fade-in duration-300">
          <ErrorBoundary nombre="Reportes"><ReportesTab actas={actas} prestadores={prestadores} /></ErrorBoundary>
        </div>
      )}

      {/* ===== RENUNCIAS TAB ===== */}
      {activeTab === 'renuncias' && (() => {
        const MOTIVOS = ['VOLUNTARIA', 'NO ASISTIÓ', 'TRASLADO', 'FALLECIMIENTO', 'OTRO'];
        const ESTADOS = ['PENDIENTE', 'EN GESTIÓN', 'CERRADA'];
        const estadoColor = (e: string) => e === 'CERRADA' ? 'bg-green-100 dark:bg-green-500/15 text-green-700 dark:text-green-400' : e === 'EN GESTIÓN' ? 'bg-amber-100 dark:bg-amber-500/15 text-amber-700 dark:text-amber-400' : 'bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300';
        const motivoColor = (m: string) => m === 'VOLUNTARIA' ? 'bg-blue-100 dark:bg-blue-500/15 text-blue-700 dark:text-blue-400' : m === 'FALLECIMIENTO' ? 'bg-red-100 dark:bg-red-500/15 text-red-700 dark:text-red-400' : m === 'TRASLADO' ? 'bg-purple-100 dark:bg-purple-500/15 text-purple-700 dark:text-purple-400' : 'bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300';

        const filtradas = renuncias.filter(r => {
          const q = renunciaSearch.toLowerCase();
          const matchQ = !q || r.documentoPaciente.toLowerCase().includes(q) || r.nombrePaciente.toLowerCase().includes(q) || r.numeroCaso.toLowerCase().includes(q) || r.contrato.toLowerCase().includes(q);
          const matchEstado = !renunciaFiltroEstado || r.estadoGestion === renunciaFiltroEstado;
          const matchMotivo = !renunciaFiltroMotivo || r.motivoRenuncia === renunciaFiltroMotivo;
          const matchPrest = !renunciaFiltroPrestador || r.prestadorId === renunciaFiltroPrestador || r.contrato === renunciaFiltroPrestador;
          return matchQ && matchEstado && matchMotivo && matchPrest;
        });

        const stats = {
          total: renuncias.length,
          pendientes: renuncias.filter(r => r.estadoGestion === 'PENDIENTE').length,
          enGestion: renuncias.filter(r => r.estadoGestion === 'EN GESTIÓN').length,
          cerradas: renuncias.filter(r => r.estadoGestion === 'CERRADA').length,
        };

        const handleSaveRenuncia = () => {
          if (!renunciaForm.documentoPaciente || !renunciaForm.tipoServicio || !renunciaForm.periodoEvaluado || !renunciaForm.responsable) {
            setMessage({ type: 'error', text: 'Completa los campos obligatorios: Documento, Tipo de Servicio, Período y Funcionario.' });
            return;
          }
          if (editingRenuncia) {
            setRenuncias(prev => prev.map(r => r.id === editingRenuncia.id ? { ...editingRenuncia, ...renunciaForm } : r));
          } else {
            const nueva: Renuncia = { ...renunciaForm, id: Date.now().toString(), createdAt: new Date().toISOString() };
            setRenuncias(prev => [nueva, ...prev]);
          }
          setShowRenunciaForm(false);
          setEditingRenuncia(null);
          setRenunciaForm(RENUNCIA_BLANK);
        };

        return (
          <div className="animate-in fade-in duration-300 space-y-6">
            {/* Header */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-2xl font-bold text-slate-800 dark:text-white flex items-center gap-2">
                <ClipboardList className="h-6 w-6 text-rose-500" /> Renuncias de Afiliados
              </h2>
              <button
                onClick={() => {
                  const dp = detectedPrestadorId ? prestadores.find(p => p.id === detectedPrestadorId) : null;
                  setRenunciaForm({
                    ...RENUNCIA_BLANK,
                    responsable: currentUser?.nombre || currentUser?.username || '',
                    prestadorId: dp?.id || '',
                    nit: dp?.nit || '',
                    contrato: dp?.contrato || '',
                    regimen: dp?.regimen || 'SUBSIDIADO',
                    periodoEvaluado: scale ? `${['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'][new Date().getMonth()]} ${new Date().getFullYear()}` : '',
                  });
                  setEditingRenuncia(null);
                  setShowRenunciaForm(true);
                }}
                className="flex items-center gap-2 px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-sm font-semibold transition-colors shadow-md"
              >
                <Plus className="h-4 w-4" /> Nueva Renuncia
              </button>
            </div>

            {/* KPI Cards */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
              {[
                { label: 'Total Registradas', value: stats.total, color: 'text-slate-700 dark:text-slate-200', bg: 'bg-slate-100 dark:bg-slate-800' },
                { label: 'Pendientes', value: stats.pendientes, color: 'text-slate-600 dark:text-slate-300', bg: 'bg-slate-50 dark:bg-slate-800/60' },
                { label: 'En Gestión', value: stats.enGestion, color: 'text-amber-600 dark:text-amber-400', bg: 'bg-amber-50 dark:bg-amber-500/10' },
                { label: 'Cerradas', value: stats.cerradas, color: 'text-green-600 dark:text-green-400', bg: 'bg-green-50 dark:bg-green-500/10' },
              ].map(k => (
                <div key={k.label} className={`${k.bg} rounded-2xl p-4 border border-slate-200 dark:border-slate-700/50`}>
                  <div className={`text-3xl font-bold ${k.color}`}>{k.value}</div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 font-medium">{k.label}</div>
                </div>
              ))}
            </div>

            {/* Filters */}
            <div className="flex flex-wrap gap-3">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                <input type="text" placeholder="Buscar por doc., nombre, caso, contrato..." value={renunciaSearch} onChange={e => setRenunciaSearch(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-rose-500/30" />
              </div>
              <select value={renunciaFiltroEstado} onChange={e => setRenunciaFiltroEstado(e.target.value)}
                className="px-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-rose-500/30">
                <option value="">Todos los estados</option>
                {ESTADOS.map(e => <option key={e} value={e}>{e}</option>)}
              </select>
              <select value={renunciaFiltroMotivo} onChange={e => setRenunciaFiltroMotivo(e.target.value)}
                className="px-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-rose-500/30">
                <option value="">Todos los motivos</option>
                {MOTIVOS.map(m => <option key={m} value={m}>{m}</option>)}
              </select>
              <select value={renunciaFiltroPrestador} onChange={e => setRenunciaFiltroPrestador(e.target.value)}
                className="px-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-rose-500/30">
                <option value="">Todos los prestadores</option>
                {prestadores.map(p => <option key={p.id} value={p.id}>{p.nombre} — {p.contrato}</option>)}
              </select>
            </div>

            {/* Form Modal */}
            {showRenunciaForm && (
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
                <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto custom-scroll">
                  <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-700">
                    <h3 className="font-bold text-lg text-slate-800 dark:text-white">{editingRenuncia ? 'Editar Renuncia' : 'Registrar Nueva Renuncia'}</h3>
                    <button onClick={() => { setShowRenunciaForm(false); setEditingRenuncia(null); }} className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 text-xl font-bold">×</button>
                  </div>
                  <div className="p-6 space-y-5">
                    {/* Prestador */}
                    <div className="space-y-1">
                      <label className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Prestador / Contrato <span className="text-rose-500">*</span></label>
                      <select value={renunciaForm.prestadorId} onChange={e => {
                        const p = prestadores.find(x => x.id === e.target.value);
                        setRenunciaForm(f => ({ ...f, prestadorId: e.target.value, nit: p?.nit || '', contrato: p?.contrato || '', regimen: p?.regimen || 'SUBSIDIADO' }));
                      }} className="w-full px-3 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-rose-500/30">
                        <option value="">— Seleccionar prestador —</option>
                        {prestadores.map(p => <option key={p.id} value={p.id}>{p.nombre} — {p.contrato} ({p.regimen})</option>)}
                      </select>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      {/* Periodo */}
                      <div className="space-y-1">
                        <label className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Período Evaluado <span className="text-rose-500">*</span></label>
                        <input type="text" placeholder="ej. Enero 2025" value={renunciaForm.periodoEvaluado} onChange={e => setRenunciaForm(f => ({ ...f, periodoEvaluado: e.target.value }))}
                          className="w-full px-3 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-rose-500/30" />
                      </div>
                      {/* Fecha Registro */}
                      <div className="space-y-1">
                        <label className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Fecha de Registro</label>
                        <input type="date" value={renunciaForm.fechaRegistro} onChange={e => setRenunciaForm(f => ({ ...f, fechaRegistro: e.target.value }))}
                          className="w-full px-3 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-rose-500/30" />
                      </div>
                      {/* Número Caso */}
                      <div className="space-y-1">
                        <label className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Número de Caso / Radicado</label>
                        <input type="text" placeholder="ej. REN-2025-001" value={renunciaForm.numeroCaso} onChange={e => setRenunciaForm(f => ({ ...f, numeroCaso: e.target.value }))}
                          className="w-full px-3 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-rose-500/30" />
                      </div>
                      {/* Documento Paciente */}
                      <div className="space-y-1">
                        <label className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Documento del Afiliado <span className="text-rose-500">*</span></label>
                        <input type="text" placeholder="Cédula / TI / RC" value={renunciaForm.documentoPaciente} onChange={e => setRenunciaForm(f => ({ ...f, documentoPaciente: e.target.value }))}
                          className="w-full px-3 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-rose-500/30" />
                      </div>
                    </div>

                    {/* Nombre paciente */}
                    <div className="space-y-1">
                      <label className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Nombre del Afiliado</label>
                      <input type="text" placeholder="Nombres y apellidos" value={renunciaForm.nombrePaciente} onChange={e => setRenunciaForm(f => ({ ...f, nombrePaciente: e.target.value }))}
                        className="w-full px-3 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-rose-500/30" />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      {/* Tipo Servicio */}
                      <div className="space-y-1">
                        <label className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Tipo de Servicio <span className="text-rose-500">*</span></label>
                        <select value={renunciaForm.tipoServicio} onChange={e => setRenunciaForm(f => ({ ...f, tipoServicio: e.target.value }))}
                          className="w-full px-3 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-rose-500/30">
                          <option value="">— Seleccionar —</option>
                          {metas.map(m => <option key={m.type} value={m.type}>{m.type}</option>)}
                        </select>
                      </div>
                      {/* Motivo */}
                      <div className="space-y-1">
                        <label className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Motivo de Renuncia</label>
                        <select value={renunciaForm.motivoRenuncia} onChange={e => setRenunciaForm(f => ({ ...f, motivoRenuncia: e.target.value }))}
                          className="w-full px-3 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-rose-500/30">
                          {MOTIVOS.map(m => <option key={m} value={m}>{m}</option>)}
                        </select>
                      </div>
                      {/* Estado Gestión */}
                      <div className="space-y-1">
                        <label className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Estado de Gestión</label>
                        <select value={renunciaForm.estadoGestion} onChange={e => setRenunciaForm(f => ({ ...f, estadoGestion: e.target.value }))}
                          className="w-full px-3 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-rose-500/30">
                          {ESTADOS.map(e => <option key={e} value={e}>{e}</option>)}
                        </select>
                      </div>
                      {/* Responsable */}
                      <div className="space-y-1">
                        <label className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Responsable / Funcionario <span className="text-rose-500">*</span></label>
                        <select value={renunciaForm.responsable} onChange={e => setRenunciaForm(f => ({ ...f, responsable: e.target.value }))}
                          className="w-full px-3 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-rose-500/30">
                          <option value="">— Seleccionar funcionario —</option>
                          {funcionarios.map(fn => <option key={fn} value={fn}>{fn}</option>)}
                          {renunciaForm.responsable && !funcionarios.includes(renunciaForm.responsable) && (
                            <option value={renunciaForm.responsable}>{renunciaForm.responsable}</option>
                          )}
                        </select>
                      </div>
                    </div>

                    {/* Observaciones */}
                    <div className="space-y-1">
                      <label className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Observaciones</label>
                      <textarea rows={3} placeholder="Detalles adicionales de la renuncia..." value={renunciaForm.observaciones} onChange={e => setRenunciaForm(f => ({ ...f, observaciones: e.target.value }))}
                        className="w-full px-3 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-rose-500/30 resize-none" />
                    </div>

                    <div className="flex gap-3 pt-2">
                      <button onClick={() => { setShowRenunciaForm(false); setEditingRenuncia(null); }} className="flex-1 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 text-sm font-medium hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors">
                        Cancelar
                      </button>
                      <button onClick={handleSaveRenuncia} className="flex-1 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-sm font-semibold transition-colors">
                        {editingRenuncia ? 'Actualizar' : 'Guardar Renuncia'}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Table */}
            {filtradas.length === 0 ? (
              <div className="glass-panel rounded-2xl p-16 flex flex-col items-center gap-4 text-center border-2 border-dashed border-slate-300 dark:border-slate-700">
                <ClipboardList className="h-12 w-12 text-slate-300 dark:text-slate-700" />
                <div>
                  <p className="font-bold text-slate-500 dark:text-slate-400">No hay renuncias registradas</p>
                  <p className="text-sm text-slate-400 mt-1">Usa el botón "Nueva Renuncia" para registrar la primera</p>
                </div>
              </div>
            ) : (
              <div className="glass-panel rounded-2xl overflow-hidden shadow-lg">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-700">
                        <th className="text-left px-4 py-3 text-[11px] font-semibold text-slate-500 uppercase tracking-wide">Caso / Período</th>
                        <th className="text-left px-4 py-3 text-[11px] font-semibold text-slate-500 uppercase tracking-wide">Afiliado</th>
                        <th className="text-left px-4 py-3 text-[11px] font-semibold text-slate-500 uppercase tracking-wide">Prestador</th>
                        <th className="text-left px-4 py-3 text-[11px] font-semibold text-slate-500 uppercase tracking-wide">Servicio</th>
                        <th className="text-left px-4 py-3 text-[11px] font-semibold text-slate-500 uppercase tracking-wide">Motivo</th>
                        <th className="text-left px-4 py-3 text-[11px] font-semibold text-slate-500 uppercase tracking-wide">Estado</th>
                        <th className="text-left px-4 py-3 text-[11px] font-semibold text-slate-500 uppercase tracking-wide">Responsable</th>
                        <th className="px-4 py-3"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-700/50">
                      {filtradas.map(r => {
                        const prest = prestadores.find(p => p.id === r.prestadorId);
                        return (
                          <tr key={r.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30 transition-colors">
                            <td className="px-4 py-3">
                              <div className="font-mono text-xs font-semibold text-rose-600 dark:text-rose-400">{r.numeroCaso || '—'}</div>
                              <div className="text-[11px] text-slate-400 mt-0.5">{r.periodoEvaluado}</div>
                              <div className="text-[10px] text-slate-400">{r.fechaRegistro}</div>
                            </td>
                            <td className="px-4 py-3">
                              <div className="font-medium text-slate-800 dark:text-slate-100 text-xs">{r.nombrePaciente || '—'}</div>
                              <div className="text-[11px] font-mono text-slate-400">{r.documentoPaciente}</div>
                            </td>
                            <td className="px-4 py-3">
                              <div className="text-xs text-slate-700 dark:text-slate-200 font-medium leading-tight">{prest?.nombre || r.nit}</div>
                              <div className="text-[10px] font-mono text-slate-400">{r.contrato}</div>
                              <span className={`text-[10px] font-bold ${r.regimen === 'CONTRIBUTIVO' ? 'text-orange-500' : 'text-emerald-500'}`}>{r.regimen}</span>
                            </td>
                            <td className="px-4 py-3">
                              <span className="text-xs text-slate-600 dark:text-slate-300">{r.tipoServicio}</span>
                            </td>
                            <td className="px-4 py-3">
                              <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${motivoColor(r.motivoRenuncia)}`}>{r.motivoRenuncia}</span>
                            </td>
                            <td className="px-4 py-3">
                              <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${estadoColor(r.estadoGestion)}`}>{r.estadoGestion}</span>
                            </td>
                            <td className="px-4 py-3 text-[11px] text-slate-500 dark:text-slate-400">{r.responsable || '—'}</td>
                            <td className="px-4 py-3">
                              <div className="flex gap-1">
                                <button onClick={() => { setEditingRenuncia(r); setRenunciaForm({ prestadorId: r.prestadorId, nit: r.nit, contrato: r.contrato, regimen: r.regimen, periodoEvaluado: r.periodoEvaluado, fechaRegistro: r.fechaRegistro, numeroCaso: r.numeroCaso, documentoPaciente: r.documentoPaciente, nombrePaciente: r.nombrePaciente, tipoServicio: r.tipoServicio, motivoRenuncia: r.motivoRenuncia, observaciones: r.observaciones, estadoGestion: r.estadoGestion, responsable: r.responsable }); setShowRenunciaForm(true); }}
                                  className="p-1.5 rounded-lg hover:bg-indigo-50 dark:hover:bg-indigo-500/10 text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors">
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                                <button onClick={() => { if (confirm('¿Eliminar esta renuncia?')) setRenuncias(prev => prev.filter(x => x.id !== r.id)); }}
                                  className="p-1.5 rounded-lg hover:bg-red-50 dark:hover:bg-red-500/10 text-slate-400 hover:text-red-500 transition-colors">
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="px-4 py-2 border-t border-slate-100 dark:border-slate-700 text-[11px] text-slate-400">
                  {filtradas.length} de {renuncias.length} registro{renuncias.length !== 1 ? 's' : ''}
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {/* ===== MODAL CAMBIAR CONTRASEÑA ===== */}
      {showChangePw && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-full max-w-sm border border-slate-200 dark:border-slate-700">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-700">
              <h3 className="font-bold text-base text-slate-800 dark:text-white flex items-center gap-2">
                <Lock className="h-4 w-4 text-indigo-500" /> Cambiar Contraseña
              </h3>
              <button onClick={() => setShowChangePw(false)} className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 text-xl font-bold leading-none">×</button>
            </div>
            <div className="p-6 space-y-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">Usuario: <span className="font-semibold text-slate-700 dark:text-slate-200">{currentUser?.username}</span></p>

              {/* Contraseña actual */}
              {(['current', 'next', 'confirm'] as const).map((field, i) => (
                <div key={field} className="space-y-1">
                  <label className="text-xs font-semibold text-slate-500 uppercase tracking-wide">
                    {field === 'current' ? 'Contraseña Actual' : field === 'next' ? 'Nueva Contraseña' : 'Confirmar Nueva Contraseña'}
                    {field !== 'current' && <span className="text-rose-500 ml-0.5">*</span>}
                  </label>
                  <div className="relative">
                    <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                    <input
                      type={showChangePwFields[field] ? 'text' : 'password'}
                      value={changePwForm[field]}
                      onChange={e => { setChangePwForm(f => ({ ...f, [field]: e.target.value })); setChangePwError(''); }}
                      placeholder={field === 'current' ? 'Tu contraseña actual' : field === 'next' ? 'Mínimo 6 caracteres' : 'Repite la nueva contraseña'}
                      className="w-full pl-9 pr-10 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                    />
                    <button type="button" onClick={() => setShowChangePwFields(f => ({ ...f, [field]: !f[field] }))}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 transition-colors">
                      {showChangePwFields[field] ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
              ))}

              {changePwError && (
                <p className="text-xs text-red-500 dark:text-red-400 font-medium bg-red-50 dark:bg-red-500/10 border border-red-200 dark:border-red-500/20 rounded-lg px-3 py-2">
                  {changePwError}
                </p>
              )}

              <div className="flex gap-3 pt-1">
                <button onClick={() => setShowChangePw(false)}
                  className="flex-1 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 text-sm font-medium hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors">
                  Cancelar
                </button>
                <button onClick={handleChangePw}
                  className="flex-1 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold transition-colors">
                  Actualizar Clave
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}

function getTipoBadgeClass(tipo: string): string {
  const t = tipo.toUpperCase();
  if (t.includes('CONSULTA') || t.includes('MEDICINA GENERAL')) return 'bg-blue-100 dark:bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-500/20';
  if (t.includes('ODONTOLOG')) return 'bg-pink-100 dark:bg-pink-500/10 text-pink-700 dark:text-pink-300 border-pink-200 dark:border-pink-500/20';
  if (t.includes('ENFERMERIA')) return 'bg-sky-100 dark:bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-500/20';
  if (t.includes('LABORATORIO')) return 'bg-cyan-100 dark:bg-cyan-500/10 text-cyan-700 dark:text-cyan-300 border-cyan-200 dark:border-cyan-500/20';
  if (t.includes('IMAGENOLOG') || t.includes('RX')) return 'bg-indigo-100 dark:bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-500/20';
  if (t.includes('GINECOLOG')) return 'bg-rose-100 dark:bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-500/20';
  if (t.includes('MEDICINA INTERNA')) return 'bg-violet-100 dark:bg-violet-500/10 text-violet-700 dark:text-violet-300 border-violet-200 dark:border-violet-500/20';
  if (t.includes('TAB') || t.includes('TRANSPORTE')) return 'bg-orange-100 dark:bg-orange-500/10 text-orange-700 dark:text-orange-300 border-orange-200 dark:border-orange-500/20';
  if (t.includes('URGENCIA')) return 'bg-red-100 dark:bg-red-500/10 text-red-700 dark:text-red-300 border-red-200 dark:border-red-500/20';
  if (t.includes('HOSP') || t.includes('HOSPITALIZ')) return 'bg-amber-100 dark:bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-500/20';
  if (t.includes('MEDICAMENTO')) return 'bg-teal-100 dark:bg-teal-500/10 text-teal-700 dark:text-teal-300 border-teal-200 dark:border-teal-500/20';
  return 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700';
}

function KpiCard({ label, value, sub, icon, color, trend }: { label: string, value: string | number, sub?: string, icon: React.ReactNode, color: string, trend: string }) {
  const colorConfig: Record<string, { border: string; accent: string; iconBg: string }> = {
    blue:    { border: 'border-blue-200 dark:border-blue-500/20',       accent: 'bg-blue-500',    iconBg: 'bg-blue-100 dark:bg-blue-500/10' },
    emerald: { border: 'border-emerald-200 dark:border-emerald-500/20', accent: 'bg-emerald-500', iconBg: 'bg-emerald-100 dark:bg-emerald-500/10' },
    purple:  { border: 'border-purple-200 dark:border-purple-500/20',   accent: 'bg-purple-500',  iconBg: 'bg-purple-100 dark:bg-purple-500/10' },
    orange:  { border: 'border-orange-200 dark:border-orange-500/20',   accent: 'bg-orange-500',  iconBg: 'bg-orange-100 dark:bg-orange-500/10' },
  };
  const cfg = colorConfig[color] || colorConfig.blue;

  const valStr = String(value);
  const len = valStr.length;
  let textClass = "text-3xl truncate";
  if (len > 12 && len <= 25) textClass = "text-lg leading-tight line-clamp-2";
  else if (len > 25) textClass = "text-sm leading-tight line-clamp-3";

  return (
    <div className={`glass-panel rounded-2xl shadow-lg transition-all duration-300 hover:-translate-y-1 ${cfg.border} flex flex-col h-full min-h-[160px] overflow-hidden`}>
      <div className={`h-1 w-full ${cfg.accent} opacity-80`} />
      <div className="p-5 flex flex-col flex-1">
        <div className="flex justify-between items-start mb-2">
          <span className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">{label}</span>
          <div className={`p-2 rounded-lg ${cfg.iconBg} flex-shrink-0 ml-2`}>
            {icon}
          </div>
        </div>
        <div className="flex-1 flex items-center">
          <div className={`font-bold text-slate-800 dark:text-white tracking-tight w-full ${textClass}`} title={valStr}>
            {value}
          </div>
        </div>
        {sub && <div className="text-xs text-slate-500 mt-2 font-medium border-t border-slate-200 dark:border-slate-800/50 pt-2 w-full truncate">{sub}</div>}
      </div>
    </div>
  );
}

export default App;