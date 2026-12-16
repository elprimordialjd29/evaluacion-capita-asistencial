import React, { useState, useMemo, useRef } from 'react';
import { utils, writeFile } from 'xlsx';
import { crearHoja, hojaDesdeObjetos, agregarHoja, nombreArchivoXls, estadoCumplimiento, ColumnaXls, SeccionXls, ValorXls } from '../utils/excelReporte';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  LineChart, Line, Cell
} from 'recharts';
import {
  FileText, Download, Printer, TrendingUp, Building2,
  Calendar, ClipboardList, Search, ChevronUp, ChevronDown
} from 'lucide-react';
import { Acta, Prestador } from '../types';
import {
  esActaHistorica, normNit, normContrato, firmaContrato, ejecutadoServicio, totalesActa, pctDe, pctCumplimientoActa,
  trimestreDeActa, TrimestreActa, TIPOS_CAPITA_AMPLIADA, TIPOS_ESPECIALIDADES, TIPOS_PAI
} from '../utils/logic';

interface Props { actas: Acta[]; prestadores: Prestador[]; }
// Acta con datos derivados para los reportes
type ActaR = Acta & { _ips: string; _nit: string; _ck: string; _mun: string; _trim: TrimestreActa | null };
const SIN_TRIM = 'sin-periodo';
const regDe = (a: { regimen?: string }) => /CONTRIB/i.test(String(a.regimen || '')) ? 'CONTRIBUTIVO' : 'SUBSIDIADO';
const sinTildes = (x: any) => String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
// Nombre de hoja de Excel válido (sin : \ / ? * [ ] y máximo 31 caracteres)
const nombreHoja = (x: string) => x.replace(/[:\\/?*\[\]]/g, '-').slice(0, 31) || 'Hoja';
type Celda = { programado: number; ejecutado: number; actas: ActaR[] };
const sumaCeldas = (lista: Record<string, Celda>[]) => {
  const out: Record<string, Celda> = {};
  lista.forEach(celdas => Object.entries(celdas).forEach(([k, c]) => {
    const t = out[k] || { programado: 0, ejecutado: 0, actas: [] };
    t.programado += c.programado; t.ejecutado += c.ejecutado; t.actas = [...t.actas, ...c.actas];
    out[k] = t;
  }));
  return out;
};

// ── Helpers ─────────────────────────────────────────────────────────────────
// Mismo cálculo del acta impresa: ejecutado = RIPS + renuencias + vinculados − duplicados excluidos, topado por servicio
const pctGlobal = (a: Acta) => pctCumplimientoActa(a);
const pctSvc = (programado: number, ejecutado: number) =>
  programado > 0 ? Math.min(Math.round(Math.min(ejecutado, programado) / programado * 100), 100) : 0;

const badge = (p: number) =>
  p >= 100 ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
  : p >= 80  ? 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
  : p >= 50  ? 'bg-orange-100 text-orange-700 dark:bg-orange-500/20 dark:text-orange-300'
  :            'bg-red-100 text-red-700 dark:bg-red-500/20 dark:text-red-300';

const barColor = (p: number) =>
  p >= 100 ? '#10b981' : p >= 80 ? '#f59e0b' : p >= 50 ? '#f97316' : '#ef4444';

const ProgressBar = ({ value }: { value: number }) => (
  <div className="flex items-center gap-2">
    <div className="flex-1 bg-slate-100 dark:bg-slate-700 rounded-full h-2 overflow-hidden">
      <div
        className="h-full rounded-full transition-all"
        style={{ width: `${value}%`, backgroundColor: barColor(value) }}
      />
    </div>
    <span className={`px-2 py-0.5 rounded-full text-xs font-bold min-w-[46px] text-center ${badge(value)}`}>
      {value}%
    </span>
  </div>
);

const Medal = ({ pos }: { pos: number }) => {
  if (pos === 1) return <span className="text-base">🥇</span>;
  if (pos === 2) return <span className="text-base">🥈</span>;
  if (pos === 3) return <span className="text-base">🥉</span>;
  return <span className="text-xs font-bold text-slate-400">{pos}</span>;
};

// ── PDF print helper ─────────────────────────────────────────────────────────
function printArea(id: string, title: string) {
  const el = document.getElementById(id);
  if (!el) return;
  const w = window.open('', '_blank', 'width=900,height=700');
  if (!w) return;
  const styles = Array.from(document.styleSheets)
    .flatMap(s => { try { return Array.from(s.cssRules).map(r => r.cssText); } catch { return []; } })
    .join('\n');
  w.document.write(`
    <html><head><title>${title}</title>
    <style>
      ${styles}
      body { font-family: sans-serif; padding: 16px; color: #111; background: white; }
      table { border-collapse: collapse; width: 100%; font-size: 11px; }
      th, td { border: 1px solid #9ca3af; padding: 4px 8px; }
      th { background: #e5e7eb; font-weight: 700; text-transform: uppercase; }
      .green { background: #d1fae5; color: #065f46; }
      .amber { background: #fef3c7; color: #92400e; }
      .red   { background: #fee2e2; color: #991b1b; }
      @page { size: letter landscape; margin: 12mm; }
    </style></head><body>
    <h2 style="margin:0 0 12px;font-size:14px">${title}</h2>
    ${el.innerHTML}
    </body></html>`);
  w.document.close();
  setTimeout(() => { w.print(); }, 400);
}

// ── Custom tooltip ────────────────────────────────────────────────────────────
const CustomTooltip = ({ active, payload, label }: any) => {
  if (!active || !payload?.length) return null;
  const val = payload[0].value as number;
  return (
    <div className="bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl shadow-lg px-3 py-2 text-xs">
      <p className="font-semibold text-slate-700 dark:text-slate-200 mb-1 max-w-[180px] truncate">{label}</p>
      <p style={{ color: barColor(val) }} className="font-bold text-sm">{val}%</p>
    </div>
  );
};

// ═══════════════════════════════════════════════════════════════════════════
export default function ReportesTab({ actas: actasEntrada, prestadores }: Props) {
  // Las actas históricas HIST-… marcan períodos evaluados fuera de la app (sin servicios ni fecha):
  // no son evaluaciones, así que no entran a los reportes (contarían como 0%). Al resto se le
  // completan los campos que falten para que un acta incompleta no deje la pantalla en blanco.
  const historicas = useMemo(() => actasEntrada.filter(esActaHistorica).length, [actasEntrada]);
  // Cada acta lleva además: IPS (NIT), contrato (sin importar cómo se escribió) y trimestre evaluado
  const actas: ActaR[] = useMemo(() => {
    const porId = new Map<string, Prestador>(prestadores.map(p => [p.id, p] as [string, Prestador]));
    return actasEntrada.filter(a => !esActaHistorica(a)).map(a => {
      const p = porId.get(a.prestadorId);
      const empresa = a.empresa || (a as any).prestadorNombre || p?.nombre || '';
      const contrato = a.contrato || p?.contrato || '';
      const fechaActa = a.fechaActa || a.createdAt || String((a as any).fechaCreacion || '').slice(0, 10);
      const nit = String(a.nit || p?.nit || '').trim();
      return {
        ...a,
        servicios: Array.isArray(a.servicios) ? a.servicios : [],
        numero: a.numero || '',
        empresa, contrato, fechaActa,
        periodoEvaluado: a.periodoEvaluado || '',
        _ips: normNit(nit) || `NOMBRE:${empresa.toUpperCase().trim()}`,
        _nit: nit,
        _ck: firmaContrato(contrato) || normContrato(contrato) || '(sin contrato)',
        _mun: a.municipio || p?.municipio || '',
        _trim: trimestreDeActa(a.periodoEvaluado || '', fechaActa),
      };
    });
  }, [actasEntrada, prestadores]);
  type RT = 'consolidado' | 'ranking' | 'prestador' | 'periodo' | 'especialidades';
  const [tab, setTab] = useState<RT>('consolidado');

  const [fIps, setFIps]           = useState('');   // IPS (NIT): todos sus contratos y regímenes
  const [ipsQ, setIpsQ]           = useState('');
  const [showIps, setShowIps]     = useState(false);
  const [fContrato, setFContrato] = useState('');   // contrato (ambos regímenes)
  const [fPeriodo, setFPeriodo]   = useState('');   // clave de trimestre
  const [fReg, setFReg]           = useState('');

  // Especialidades Básicas filters
  const [espPeriodo, setEspPeriodo] = useState('');
  const [espReg, setEspReg]         = useState('');
  const [espView, setEspView]       = useState<'prestador'|'municipio'|'departamento'>('prestador');

  const [selPrest, setSelPrest]     = useState('');
  const [prestSearch, setPrestSearch] = useState('');
  const [showPS, setShowPS]         = useState(false);
  const [selPeriodo, setSelPeriodo] = useState('');

  const [sortCol, setSortCol] = useState<'pctAvg'|'actas'|'pctMin'|'pctMax'>('pctAvg');
  const [sortDir, setSortDir] = useState<'asc'|'desc'>('desc');

  // Períodos como trimestres (1T · Marzo, 2T · Abril, Mayo, Junio…): agrupa todas las formas en que se escribió el período
  const trimestres = useMemo(() => {
    const m = new Map<string, TrimestreActa>();
    let sin = 0;
    actas.forEach(a => { if (a._trim) m.set(a._trim.clave, a._trim); else sin++; });
    return { lista: [...m.values()].sort((x, y) => y.orden - x.orden), sin };
  }, [actas]);
  const enTrim = (a: ActaR, v: string) => !v || (v === SIN_TRIM ? !a._trim : a._trim?.clave === v);
  const etiquetaTrim = (v: string) => v === SIN_TRIM ? 'Período sin meses reconocibles' : (trimestres.lista.find(t => t.clave === v)?.etiqueta || v);
  const opcionesTrim = (
    <>
      {trimestres.lista.map(t => <option key={t.clave} value={t.clave}>{t.etiqueta}</option>)}
      {trimestres.sin > 0 && <option value={SIN_TRIM}>Período sin meses reconocibles ({trimestres.sin})</option>}
    </>
  );
  // IPS = mismo NIT: une todos sus contratos y regímenes
  const ipsLista = useMemo(() => {
    const nombreRegistro = new Map<string, string>();
    prestadores.forEach(p => { const k = normNit(p.nit); if (k && p.nombre && !nombreRegistro.has(k)) nombreRegistro.set(k, p.nombre); });
    const m = new Map<string, { key: string; nombre: string; nit: string; municipio: string; contratos: Set<string>; textos: Set<string>; actas: number }>();
    actas.forEach(a => {
      const e = m.get(a._ips) || { key: a._ips, nombre: nombreRegistro.get(a._ips) || a.empresa, nit: a._nit, municipio: a._mun, contratos: new Set<string>(), textos: new Set<string>(), actas: 0 };
      if (!e.nombre) e.nombre = a.empresa;
      if (!e.nit && a._nit) e.nit = a._nit;
      if (!e.municipio && a._mun) e.municipio = a._mun;
      e.contratos.add(a._ck); if (a.contrato) e.textos.add(a.contrato); e.actas++;
      m.set(a._ips, e);
    });
    return [...m.values()].sort((x, y) => x.nombre.localeCompare(y.nombre));
  }, [actas, prestadores]);
  // Búsqueda por nombre, NIT o número de contrato
  const coincideIps = (e: typeof ipsLista[number], q: string) => {
    const t = sinTildes(q).trim();
    if (!t) return true;
    const dig = t.replace(/\D/g, '');
    return sinTildes(e.nombre).includes(t) ||
      (dig.length >= 3 && String(e.nit).replace(/\D/g, '').includes(dig)) ||
      [...e.textos].some(c => sinTildes(c).includes(t));
  };
  const ipsSel = fIps ? ipsLista.find(i => i.key === fIps) : undefined;
  // Contratos (los dos regímenes juntos), del prestador elegido o de todos
  const contratosLista = useMemo(() => {
    const m = new Map<string, { key: string; texto: string; nombre: string; regimenes: Set<string>; actas: number }>();
    actas.filter(a => !fIps || a._ips === fIps).forEach(a => {
      const e = m.get(a._ck) || { key: a._ck, texto: a.contrato || '(sin contrato)', nombre: a.empresa, regimenes: new Set<string>(), actas: 0 };
      e.regimenes.add(regDe(a)); e.actas++;
      m.set(a._ck, e);
    });
    return [...m.values()].sort((x, y) => x.nombre.localeCompare(y.nombre) || x.texto.localeCompare(y.texto));
  }, [actas, fIps]);
  const allRegimenes = useMemo(() =>
    [...new Set(actas.map(a => (a.regimen||'SUBSIDIADO').toUpperCase()))].sort(),
    [actas]);
  const allPrestadores = useMemo(() =>
    [...new Map(actas.map(a => [a.prestadorId, { id: a.prestadorId, nombre: a.empresa, contrato: a.contrato, nit: a._nit, regimen: regDe(a) }])).values()],
    [actas]);
  const coincidePrest = (p: typeof allPrestadores[number], q: string) => {
    const t = sinTildes(q).trim();
    if (!t) return true;
    const dig = t.replace(/\D/g, '');
    return sinTildes(p.nombre).includes(t) || sinTildes(p.contrato).includes(t) || (dig.length >= 3 && String(p.nit).replace(/\D/g, '').includes(dig));
  };

  // ── 1. CONSOLIDADO ────────────────────────────────────────────────────
  const consolidado = useMemo(() =>
    actas.filter(a =>
      (!fIps || a._ips === fIps) &&
      (!fContrato || a._ck === fContrato) &&
      enTrim(a, fPeriodo) &&
      (!fReg || regDe(a) === fReg)
    ).map(a => ({ ...a, pct: pctGlobal(a) }))
     .sort((a, b) => b.fechaActa.localeCompare(a.fechaActa)),
    [actas, fIps, fContrato, fPeriodo, fReg]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Reporte unificado: un prestador (todos sus contratos) o un contrato (ambos regímenes) ──
  const unificado = useMemo(() => {
    if ((!fIps && !fContrato) || consolidado.length === 0) return null;
    const sinT: TrimestreActa = { clave: SIN_TRIM, codigo: 'Sin período', ciclo: 0, orden: -1, etiqueta: 'Sin período reconocible', meses: '' };
    const columnas = new Map<string, TrimestreActa>();
    const filas = new Map<string, { ck: string; contrato: string; regimen: string; celdas: Record<string, Celda>; programado: number; ejecutado: number; actas: number }>();
    const servicios = new Map<string, { tipo: string; programado: number; ejecutado: number }>();
    let programado = 0, ejecutado = 0, sumaPct = 0;
    consolidado.forEach(a => {
      const t = a._trim || sinT;
      columnas.set(t.clave, t);
      const r = regDe(a);
      const k = `${a._ck}||${r}`;
      const f = filas.get(k) || { ck: a._ck, contrato: a.contrato || '(sin contrato)', regimen: r, celdas: {}, programado: 0, ejecutado: 0, actas: 0 };
      const tot = totalesActa(a);
      const c = f.celdas[t.clave] || { programado: 0, ejecutado: 0, actas: [] };
      c.programado += tot.programado; c.ejecutado += tot.ejecutado; c.actas = [...c.actas, a];
      f.celdas[t.clave] = c;
      f.programado += tot.programado; f.ejecutado += tot.ejecutado; f.actas++;
      filas.set(k, f);
      a.servicios.forEach(s => {
        const e = servicios.get(s.tipo) || { tipo: s.tipo, programado: 0, ejecutado: 0 };
        e.programado += s.programado || 0; e.ejecutado += Math.min(ejecutadoServicio(s), s.programado || 0);
        servicios.set(s.tipo, e);
      });
      programado += tot.programado; ejecutado += tot.ejecutado; sumaPct += a.pct;
    });
    const filasArr = [...filas.values()].sort((x, y) => x.contrato.localeCompare(y.contrato) || (x.regimen === 'SUBSIDIADO' ? -1 : 1));
    const porContrato: (typeof filasArr)[] = [];
    filasArr.forEach(f => { const g = porContrato.find(x => x[0].ck === f.ck); if (g) g.push(f); else porContrato.push([f]); });
    const orden = [...TIPOS_CAPITA_AMPLIADA, ...TIPOS_ESPECIALIDADES, ...TIPOS_PAI, 'PAI'];
    const idx = (t: string) => { const i = orden.indexOf(t); return i < 0 ? 999 : i; };
    return {
      titulo: ipsSel?.nombre || consolidado[0].empresa,
      nit: ipsSel?.nit || consolidado[0]._nit,
      municipio: ipsSel?.municipio || consolidado[0]._mun,
      contrato: fContrato ? (contratosLista.find(c => c.key === fContrato)?.texto || consolidado[0].contrato) : '',
      columnas: [...columnas.values()].sort((x, y) => x.orden - y.orden),
      porContrato,
      totalCol: sumaCeldas(filasArr.map(f => f.celdas)),
      programado, ejecutado, pct: pctDe(programado, ejecutado),
      promedio: Math.round(sumaPct / consolidado.length),
      actas: consolidado.length,
      contratos: porContrato.length,
      servicios: [...servicios.values()].sort((x, y) => idx(x.tipo) - idx(y.tipo) || x.tipo.localeCompare(y.tipo)),
    };
  }, [consolidado, fIps, fContrato, ipsSel, contratosLista]);

  // ── Excel: hojas legibles (título, filtros, formatos, semáforo) ─────────
  const NOTAS_XLS = [
    'CÓMO LEER: % de cumplimiento = ejecutado ÷ programado. El ejecutado de cada servicio es el de RIPS + renuencias + líneas vinculadas − duplicados excluidos, y no pasa la meta del servicio (igual que el acta impresa).',
    'Trimestres: 1T = marzo · 2T = abril, mayo, junio · 3T = julio, agosto, septiembre · 4T = octubre, noviembre, diciembre · O/S = enero y febrero del año siguiente (contratos 2025: trimestres de calendario).',
    'Estado: 🟢 Cumple (100%) · 🟡 80–99% · 🟠 50–79% · 🔴 Menos de 50%.',
  ];
  const trimTxt = (t: TrimestreActa | null) => t ? `${t.codigo} ${t.ciclo}` : 'Sin período';
  // "Julio, Agosto, Septiembre" → "Jul–Sep"; "Marzo" → "Mar"; "Enero, Febrero 2027" → "Ene–Feb 2027"
  const mesesCortos = (t: TrimestreActa) => {
    const partes = t.meses.split(',').map(x => x.trim()).filter(Boolean);
    const anio = (t.meses.match(/\d{4}/) || [''])[0];
    const corto = (x: string) => x.replace(/\d{4}/, '').trim().slice(0, 3);
    return partes.length > 1 ? `${corto(partes[0])}–${corto(partes[partes.length - 1])}${anio ? ' ' + anio : ''}` : `${corto(partes[0] || '')}${anio ? ' ' + anio : ''}`;
  };
  const tituloTrim = (t: TrimestreActa) => t.clave === SIN_TRIM ? 'Sin período' : `${t.codigo} ${t.ciclo} (${mesesCortos(t)})`;
  const fechaHoy = () => new Date().toLocaleDateString('es-CO');
  const fechaArchivo = () => new Date().toISOString().slice(0, 10);
  const COLS_ACTAS: ColumnaXls[] = [
    { titulo: 'N° Acta' }, { titulo: 'Prestador' }, { titulo: 'NIT' }, { titulo: 'Municipio' }, { titulo: 'Contrato' }, { titulo: 'Régimen' },
    { titulo: 'Trimestre' }, { titulo: 'Período evaluado (como se escribió)' }, { titulo: 'Fecha del acta' },
    { titulo: 'Programado', tipo: 'numero' }, { titulo: 'Ejecutado', tipo: 'numero' }, { titulo: '% Cumplimiento', tipo: 'pct' }, { titulo: 'Estado' },
  ];
  const filaActaXls = (a: ActaR): ValorXls[] => {
    const t = totalesActa(a); const p = pctGlobal(a);
    return [a.numero, a.empresa, a._nit, a._mun, a.contrato, regDe(a), trimTxt(a._trim), a.periodoEvaluado, a.fechaActa, t.programado, t.ejecutado, p, estadoCumplimiento(p)];
  };
  const hojaActas = (titulo: string, subt: string[], lista: ActaR[]) =>
    crearHoja({ titulo, subtitulos: subt, secciones: [{ columnas: COLS_ACTAS, filas: lista.map(filaActaXls), filtro: true }], notas: NOTAS_XLS });
  // Una fila por servicio de cada acta (en vez de una columna por servicio)
  const hojaServicios = (titulo: string, subt: string[], lista: ActaR[]) => crearHoja({
    titulo, subtitulos: subt, notas: NOTAS_XLS,
    secciones: [{
      filtro: true,
      columnas: [{ titulo: 'N° Acta' }, { titulo: 'Prestador' }, { titulo: 'NIT' }, { titulo: 'Contrato' }, { titulo: 'Régimen' }, { titulo: 'Trimestre' },
        { titulo: 'Servicio' }, { titulo: 'Programado', tipo: 'numero' }, { titulo: 'Ejecutado', tipo: 'numero' }, { titulo: '% Cumplimiento', tipo: 'pct' }, { titulo: 'Estado' }],
      filas: lista.flatMap(a => a.servicios.map(sv => {
        const prog = sv.programado || 0;
        const ej = Math.min(ejecutadoServicio(sv), prog);
        const p = prog > 0 ? pctSvc(prog, ejecutadoServicio(sv)) : null;
        return [a.numero, a.empresa, a._nit, a.contrato, regDe(a), trimTxt(a._trim), sv.tipo, prog, ej, p, estadoCumplimiento(p)] as ValorXls[];
      })),
    }],
  });

  const exportConsolidadoXlsx = () => {
    const contratoTxt = fContrato ? (contratosLista.find(c => c.key === fContrato)?.texto || fContrato) : '';
    const subt = [
      `Filtros — Prestador: ${ipsSel ? `${ipsSel.nombre} (NIT ${ipsSel.nit || '—'})` : 'todos'} · Contrato: ${contratoTxt || 'todos'} · Período: ${fPeriodo ? etiquetaTrim(fPeriodo) : 'todos'} · Régimen: ${fReg ? fReg.toLowerCase() : 'ambos'}`,
      `Generado el ${fechaHoy()} · ${consolidado.length} acta${consolidado.length !== 1 ? 's' : ''}`,
    ];
    const prog = consolidado.reduce((x, a) => x + totalesActa(a).programado, 0);
    const ejec = consolidado.reduce((x, a) => x + totalesActa(a).ejecutado, 0);
    const pctTot = pctDe(prog, ejec);
    const prom = consolidado.length ? Math.round(consolidado.reduce((x, a) => x + a.pct, 0) / consolidado.length) : 0;
    const secciones: SeccionXls[] = [{
      titulo: 'Indicadores',
      columnas: [{ titulo: 'Indicador' }, { titulo: 'Valor' }],
      filas: [
        ['Actas', { v: consolidado.length, tipo: 'numero' }],
        ['Prestadores (por NIT)', { v: new Set(consolidado.map(a => a._ips)).size, tipo: 'numero' }],
        ['Contratos', { v: new Set(consolidado.map(a => a._ck)).size, tipo: 'numero' }],
        ['Programado', { v: prog, tipo: 'numero' }],
        ['Ejecutado', { v: ejec, tipo: 'numero' }],
        ['% Cumplimiento total (ejecutado ÷ programado)', { v: pctTot, tipo: 'pct' }],
        ['% Promedio de las actas', { v: prom, tipo: 'pct' }],
        ['Estado', estadoCumplimiento(pctTot)],
      ],
    }];
    if (unificado) {
      const cols: ColumnaXls[] = [{ titulo: 'Contrato' }, { titulo: 'Régimen' },
        ...unificado.columnas.map(t => ({ titulo: tituloTrim(t), tipo: 'pct' as const })),
        { titulo: 'Programado', tipo: 'numero' }, { titulo: 'Ejecutado', tipo: 'numero' }, { titulo: '% Cumplimiento', tipo: 'pct' }, { titulo: 'Estado' }];
      const fila = (contrato: string, regimen: string, celdas: Record<string, Celda>, p: number, e: number): ValorXls[] =>
        [contrato, regimen, ...unificado.columnas.map(t => celdas[t.clave] ? pctDe(celdas[t.clave].programado, celdas[t.clave].ejecutado) : null), p, e, pctDe(p, e), estadoCumplimiento(pctDe(p, e))];
      const filas: ValorXls[][] = [];
      unificado.porContrato.forEach(g => {
        g.forEach(f => filas.push(fila(f.contrato, f.regimen, f.celdas, f.programado, f.ejecutado)));
        if (g.length > 1) filas.push(fila(`Total contrato ${g[0].contrato}`, 'Subsidiado + Contributivo', sumaCeldas(g.map(f => f.celdas)), g.reduce((x, f) => x + f.programado, 0), g.reduce((x, f) => x + f.ejecutado, 0)));
      });
      secciones.push({ titulo: 'Cumplimiento por contrato, régimen y trimestre', columnas: cols, filas,
        totales: [fila(`Total ${unificado.contrato ? 'contrato' : 'prestador'}`, '', unificado.totalCol, unificado.programado, unificado.ejecutado)] });
      secciones.push({ titulo: 'Cumplimiento por servicio',
        columnas: [{ titulo: 'Servicio' }, { titulo: 'Programado', tipo: 'numero' }, { titulo: 'Ejecutado', tipo: 'numero' }, { titulo: '% Cumplimiento', tipo: 'pct' }, { titulo: 'Estado' }],
        filas: unificado.servicios.map(sv => [sv.tipo, sv.programado, sv.ejecutado, pctDe(sv.programado, sv.ejecutado), estadoCumplimiento(pctDe(sv.programado, sv.ejecutado))]),
        totales: [['Total', unificado.programado, unificado.ejecutado, unificado.pct, estadoCumplimiento(unificado.pct)]] });
    } else {
      // Sin prestador elegido: cada prestador (NIT) con su % por trimestre
      const trims: TrimestreActa[] = [...new Map<string, TrimestreActa>(consolidado.map(a => { const t = a._trim || { clave: SIN_TRIM, codigo: 'Sin período', ciclo: 0, orden: -1, etiqueta: 'Sin período', meses: '' }; return [t.clave, t] as [string, TrimestreActa]; })).values()].sort((x, y) => x.orden - y.orden);
      const porIps = new Map<string, { nombre: string; nit: string; mun: string; contratos: Set<string>; actas: number; celdas: Record<string, Celda>; prog: number; ejec: number }>();
      consolidado.forEach(a => {
        const e = porIps.get(a._ips) || { nombre: ipsLista.find(i => i.key === a._ips)?.nombre || a.empresa, nit: a._nit, mun: a._mun, contratos: new Set<string>(), actas: 0, celdas: {}, prog: 0, ejec: 0 };
        const tot = totalesActa(a); const k = a._trim?.clave || SIN_TRIM;
        const c = e.celdas[k] || { programado: 0, ejecutado: 0, actas: [] };
        c.programado += tot.programado; c.ejecutado += tot.ejecutado; c.actas = [...c.actas, a]; e.celdas[k] = c;
        e.contratos.add(a._ck); e.actas++; e.prog += tot.programado; e.ejec += tot.ejecutado;
        porIps.set(a._ips, e);
      });
      const lista = [...porIps.values()].sort((x, y) => x.nombre.localeCompare(y.nombre));
      const totCol = sumaCeldas(lista.map(e => e.celdas));
      secciones.push({
        titulo: 'Cumplimiento por prestador y trimestre',
        columnas: [{ titulo: 'Prestador' }, { titulo: 'NIT' }, { titulo: 'Municipio' }, { titulo: 'Contratos', tipo: 'numero' }, { titulo: 'Actas', tipo: 'numero' },
          ...trims.map(t => ({ titulo: tituloTrim(t), tipo: 'pct' as const })),
          { titulo: 'Programado', tipo: 'numero' }, { titulo: 'Ejecutado', tipo: 'numero' }, { titulo: '% Cumplimiento', tipo: 'pct' }, { titulo: 'Estado' }],
        filas: lista.map(e => [e.nombre, e.nit, e.mun, e.contratos.size, e.actas,
          ...trims.map(t => e.celdas[t.clave] ? pctDe(e.celdas[t.clave].programado, e.celdas[t.clave].ejecutado) : null),
          e.prog, e.ejec, pctDe(e.prog, e.ejec), estadoCumplimiento(pctDe(e.prog, e.ejec))]),
        totales: [['Total', '', '', new Set(consolidado.map(a => a._ck)).size, consolidado.length,
          ...trims.map(t => totCol[t.clave] ? pctDe(totCol[t.clave].programado, totCol[t.clave].ejecutado) : null),
          prog, ejec, pctTot, estadoCumplimiento(pctTot)]],
      });
    }
    const wb = utils.book_new();
    agregarHoja(wb, 'Resumen', crearHoja({
      titulo: unificado ? `Reporte unificado — ${unificado.contrato ? `contrato ${unificado.contrato} · ` : ''}${unificado.titulo}` : 'Reporte consolidado de actas de evaluación',
      subtitulos: [unificado ? `NIT ${unificado.nit || '—'}${unificado.municipio ? ` · ${unificado.municipio}` : ''} · ${unificado.contratos} contrato${unificado.contratos !== 1 ? 's' : ''}` : 'DUSAKAWI EPSI — Evaluación Cápita Asistencial', ...subt],
      secciones, notas: NOTAS_XLS,
    }));
    agregarHoja(wb, 'Actas', hojaActas('Actas incluidas (una fila por acta)', subt, consolidado));
    agregarHoja(wb, 'Servicios por acta', hojaServicios('Cumplimiento de cada servicio en cada acta', subt, consolidado));
    writeFile(wb, nombreArchivoXls(unificado ? `Reporte ${unificado.contrato || unificado.titulo}` : 'Reporte consolidado', fechaArchivo()));
  };

  // ── 2. RANKING ────────────────────────────────────────────────────────
  const ranking = useMemo(() => {
    const map = new Map<string, { id:string; nombre:string; contrato:string; regimen:string; actas:number; sum:number; min:number; max:number }>();
    actas.forEach(a => {
      const p = pctGlobal(a);
      if (!map.has(a.prestadorId)) map.set(a.prestadorId, { id: a.prestadorId, nombre: a.empresa, contrato: a.contrato, regimen: a.regimen||'SUBSIDIADO', actas:0, sum:0, min:200, max:0 });
      const e = map.get(a.prestadorId)!;
      e.actas++; e.sum += p; e.min = Math.min(e.min, p); e.max = Math.max(e.max, p);
    });
    const arr = [...map.values()].map(e => ({ ...e, pctAvg: Math.round(e.sum / e.actas) }));
    arr.sort((a, b) => sortDir === 'desc' ? b[sortCol] - a[sortCol] : a[sortCol] - b[sortCol]);
    return arr;
  }, [actas, sortCol, sortDir]);

  const toggleSort = (col: typeof sortCol) => {
    if (sortCol === col) setSortDir(d => d === 'desc' ? 'asc' : 'desc');
    else { setSortCol(col); setSortDir('desc'); }
  };
  const SortIcon = ({ col }: { col: typeof sortCol }) =>
    sortCol !== col ? null : sortDir === 'desc'
      ? <ChevronDown className="h-3 w-3 inline ml-0.5" />
      : <ChevronUp className="h-3 w-3 inline ml-0.5" />;

  const exportRankingXlsx = () => {
    const rows = ranking.map((e, i) => ({
      'Puesto': i+1, 'Prestador': e.nombre, 'Contrato': e.contrato, 'Régimen': e.regimen,
      'N° Actas': e.actas, '% Promedio': e.pctAvg, '% Mínimo': e.min, '% Máximo': e.max, 'Estado': estadoCumplimiento(e.pctAvg),
    }));
    const wb = utils.book_new();
    agregarHoja(wb, 'Ranking', hojaDesdeObjetos('Ranking de prestadores por % promedio de cumplimiento',
      [`Cada fila es un registro de prestador (contrato + régimen) · Generado el ${fechaHoy()}`], rows, NOTAS_XLS));
    writeFile(wb, nombreArchivoXls(`Ranking prestadores`, fechaArchivo()));
  };

  // Nombre corto para gráfica
  const shortName = (nombre: string) => {
    const words = nombre.trim().split(/\s+/);
    if (words.length <= 2) return nombre;
    return words.slice(0, 2).join(' ');
  };

  // ── 3. POR PRESTADOR ─────────────────────────────────────────────────
  const prestActas = useMemo(() =>
    selPrest
      ? actas.filter(a => a.prestadorId === selPrest)
          .map(a => ({ ...a, pct: pctGlobal(a) }))
          .sort((a, b) => a.periodoEvaluado.localeCompare(b.periodoEvaluado))
      : [],
    [actas, selPrest]);

  const chartDataPrest = prestActas.map(a => ({ periodo: a.periodoEvaluado, pct: a.pct }));

  const allServiceTypes = useMemo(() => {
    const types = new Set<string>();
    prestActas.forEach(a => a.servicios.forEach(s => types.add(s.tipo)));
    return [...types];
  }, [prestActas]);

  const exportPrestadorXlsx = () => {
    if (!selPrest) return;
    const a0 = prestActas[0];
    const nombre = prestadores.find(p => p.id === selPrest)?.nombre || a0?.empresa || selPrest;
    const subt = [`NIT ${a0?._nit || '—'} · Contrato ${a0?.contrato || '—'} · ${a0 ? regDe(a0) : ''} · Generado el ${fechaHoy()}`];
    const wb = utils.book_new();
    agregarHoja(wb, 'Actas', hojaActas(`Evolución de ${nombre}`, subt, prestActas));
    agregarHoja(wb, 'Servicios por acta', hojaServicios(`Servicios de ${nombre} en cada acta`, subt, prestActas));
    writeFile(wb, nombreArchivoXls(`Reporte ${nombre} ${a0?.contrato || ''}`, fechaArchivo()));
  };

  // ── 4. POR PERÍODO ────────────────────────────────────────────────────
  const periodoData = useMemo(() =>
    selPeriodo
      ? actas.filter(a => enTrim(a, selPeriodo))
          .map(a => ({ ...a, pct: pctGlobal(a) }))
          .sort((a, b) => b.pct - a.pct)
      : [],
    [actas, selPeriodo]); // eslint-disable-line react-hooks/exhaustive-deps

  const exportPeriodoXlsx = () => {
    if (!selPeriodo) return;
    const subt = [`${periodoData.length} acta${periodoData.length !== 1 ? 's' : ''}, de mayor a menor cumplimiento · Generado el ${fechaHoy()}`];
    const wb = utils.book_new();
    agregarHoja(wb, 'Actas', hojaActas(`Cumplimiento del período ${etiquetaTrim(selPeriodo)}`, subt, periodoData));
    agregarHoja(wb, 'Servicios por acta', hojaServicios(`Servicios del período ${etiquetaTrim(selPeriodo)}`, subt, periodoData));
    writeFile(wb, nombreArchivoXls(`Reporte periodo ${etiquetaTrim(selPeriodo).split('·')[0]}`, fechaArchivo()));
  };

  // ── 5. ESPECIALIDADES BÁSICAS ─────────────────────────────────────────
  const ESPECIALIDADES = [
    { key: 'GINECOLOGÍA',      match: (t: string) => /GINEC/i.test(t) },
    { key: 'PEDIATRÍA',        match: (t: string) => /PEDIAT/i.test(t) },
    { key: 'MEDICINA INTERNA', match: (t: string) => /MEDICINA INTERNA|MED\.?\s*INTERNA/i.test(t) },
    { key: 'NUTRICIÓN',        match: (t: string) => /NUTRI/i.test(t) },
    { key: 'PSICOLOGÍA',       match: (t: string) => /PSICOL/i.test(t) },
  ];

  type EspRow = { key: string; nombre: string; municipio: string; departamento: string; regimen: string; contrato: string; esp: Record<string, { prog: number; ejec: number }> };

  const espData = useMemo(() => {
    const filtered = actas.filter(a =>
      enTrim(a, espPeriodo) &&
      (!espReg || (a.regimen||'SUBSIDIADO').toUpperCase() === espReg)
    );

    // Aggregate by prestadorId
    const byPrest = new Map<string, EspRow>();
    filtered.forEach(a => {
      const p = prestadores.find(x => x.id === a.prestadorId);
      if (!byPrest.has(a.prestadorId)) {
        byPrest.set(a.prestadorId, {
          key: a.prestadorId, nombre: a.empresa, municipio: a.municipio || p?.municipio || '',
          departamento: a.departamento || p?.departamento || '', regimen: a.regimen || 'SUBSIDIADO',
          contrato: a.contrato, esp: Object.fromEntries(ESPECIALIDADES.map(e => [e.key, { prog: 0, ejec: 0 }])),
        });
      }
      const row = byPrest.get(a.prestadorId)!;
      a.servicios.forEach(s => {
        const esp = ESPECIALIDADES.find(e => e.match(s.tipo));
        if (esp) {
          row.esp[esp.key].prog += s.programado;
          row.esp[esp.key].ejec += Math.min(ejecutadoServicio(s), s.programado);
        }
      });
    });

    // Aggregate by municipio
    const byMun = new Map<string, EspRow>();
    [...byPrest.values()].forEach(row => {
      const k = row.municipio || '(Sin municipio)';
      if (!byMun.has(k)) byMun.set(k, { key: k, nombre: k, municipio: k, departamento: row.departamento, regimen: '', contrato: '', esp: Object.fromEntries(ESPECIALIDADES.map(e => [e.key, { prog: 0, ejec: 0 }])) });
      const m = byMun.get(k)!;
      ESPECIALIDADES.forEach(e => { m.esp[e.key].prog += row.esp[e.key].prog; m.esp[e.key].ejec += row.esp[e.key].ejec; });
    });

    // Aggregate by departamento
    const byDep = new Map<string, EspRow>();
    [...byPrest.values()].forEach(row => {
      const k = row.departamento || '(Sin departamento)';
      if (!byDep.has(k)) byDep.set(k, { key: k, nombre: k, municipio: '', departamento: k, regimen: '', contrato: '', esp: Object.fromEntries(ESPECIALIDADES.map(e => [e.key, { prog: 0, ejec: 0 }])) });
      const d = byDep.get(k)!;
      ESPECIALIDADES.forEach(e => { d.esp[e.key].prog += row.esp[e.key].prog; d.esp[e.key].ejec += row.esp[e.key].ejec; });
    });

    return {
      prestador: [...byPrest.values()].sort((a, b) => a.nombre.localeCompare(b.nombre)),
      municipio: [...byMun.values()].sort((a, b) => a.nombre.localeCompare(b.nombre)),
      departamento: [...byDep.values()].sort((a, b) => a.nombre.localeCompare(b.nombre)),
    };
  }, [actas, prestadores, espPeriodo, espReg]);

  const espPct = (row: EspRow, key: string) => {
    const { prog, ejec } = row.esp[key];
    return prog > 0 ? Math.min(Math.round(ejec / prog * 100), 100) : null;
  };

  const exportEspXlsx = () => {
    const rows = espData[espView].map(row => {
      const r: Record<string, string|number> = { 'Nombre': row.nombre };
      if (espView === 'prestador') { r['Contrato'] = row.contrato; r['Municipio'] = row.municipio; r['Departamento'] = row.departamento; r['Régimen'] = row.regimen; }
      if (espView === 'municipio') r['Departamento'] = row.departamento;
      ESPECIALIDADES.forEach(e => {
        const p = espPct(row, e.key);
        r[`${e.key} Prog.`] = row.esp[e.key].prog;
        r[`${e.key} Ejec.`] = row.esp[e.key].ejec;
        r[`${e.key} %`] = p !== null ? p : 'N/A';
      });
      return r;
    });
    const wb = utils.book_new();
    agregarHoja(wb, 'Especialidades Básicas', hojaDesdeObjetos(
      `Especialidades básicas por ${espView === 'prestador' ? 'prestador' : espView === 'municipio' ? 'municipio' : 'departamento'}`,
      [`Período: ${espPeriodo ? etiquetaTrim(espPeriodo) : 'todos'} · Régimen: ${espReg ? espReg.toLowerCase() : 'ambos'} · Generado el ${fechaHoy()}`,
       'Para cada especialidad: programado (Prog.), ejecutado (Ejec.) y % de cumplimiento; N/A = no contratada.'],
      rows, NOTAS_XLS));
    writeFile(wb, nombreArchivoXls(`Especialidades basicas ${espView}`, fechaArchivo()));
  };

  // ── Summary stats ──────────────────────────────────────────────────────
  const stats = useMemo(() => {
    if (!actas.length) return null;
    const pcts = actas.map(pctGlobal);
    const avg = Math.round(pcts.reduce((a,b) => a+b, 0) / pcts.length);
    const al100 = pcts.filter(p => p >= 100).length;
    const below80 = pcts.filter(p => p < 80).length;
    return { avg, al100, below80, total: actas.length };
  }, [actas]);

  // ── Tab buttons ────────────────────────────────────────────────────────
  const tabs: { key: RT; label: string; icon: React.ReactNode }[] = [
    { key: 'consolidado',    label: 'Consolidado',          icon: <ClipboardList className="h-4 w-4" /> },
    { key: 'ranking',        label: 'Ranking',              icon: <TrendingUp className="h-4 w-4" /> },
    { key: 'prestador',      label: 'Por Prestador',        icon: <Building2 className="h-4 w-4" /> },
    { key: 'periodo',        label: 'Por Período',          icon: <Calendar className="h-4 w-4" /> },
    { key: 'especialidades', label: 'Especialidades Básicas', icon: <FileText className="h-4 w-4" /> },
  ];

  const inputCls = 'w-full px-3 py-1.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500';
  const btnXls   = 'flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium transition-colors';
  const btnPdf   = 'flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium transition-colors';

  return (
    <div className="space-y-5 animate-in fade-in duration-300">

      {/* Header + KPIs */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <h2 className="text-xl font-bold text-slate-800 dark:text-white flex items-center gap-2">
          <FileText className="h-5 w-5 text-indigo-500" /> Reportes
        </h2>
        {stats && (
          <div className="flex gap-3 flex-wrap">
            <div className="glass-panel rounded-xl px-4 py-2 text-center min-w-[90px]">
              <p className="text-xs text-slate-500 uppercase font-semibold">Total Actas</p>
              <p className="text-2xl font-bold text-slate-800 dark:text-white">{stats.total}</p>
              {historicas > 0 && (
                <p className="text-[10px] text-slate-400" title="Actas HIST-… de la hoja de seguimiento (evaluadas fuera de la app, sin servicios)">
                  + {historicas} históricas no incluidas
                </p>
              )}
            </div>
            <div className="glass-panel rounded-xl px-4 py-2 text-center min-w-[90px]">
              <p className="text-xs text-slate-500 uppercase font-semibold">% Promedio</p>
              <p className={`text-2xl font-bold ${stats.avg >= 80 ? 'text-emerald-600' : stats.avg >= 50 ? 'text-amber-600' : 'text-red-600'}`}>{stats.avg}%</p>
            </div>
            <div className="glass-panel rounded-xl px-4 py-2 text-center min-w-[90px]">
              <p className="text-xs text-slate-500 uppercase font-semibold">Al 100%</p>
              <p className="text-2xl font-bold text-emerald-600">{stats.al100}</p>
            </div>
            <div className="glass-panel rounded-xl px-4 py-2 text-center min-w-[90px]">
              <p className="text-xs text-slate-500 uppercase font-semibold">Bajo 80%</p>
              <p className="text-2xl font-bold text-red-600">{stats.below80}</p>
            </div>
          </div>
        )}
      </div>

      {/* Sub-tabs */}
      <div className="flex flex-wrap gap-2">
        {tabs.map(t => (
          <button key={t.key} onClick={() => setTab(t.key)}
            className={`flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-medium transition-all ${tab === t.key ? 'bg-indigo-600 text-white shadow-md' : 'glass-panel text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'}`}>
            {t.icon}{t.label}
          </button>
        ))}
      </div>

      {/* ══ 1. CONSOLIDADO ══════════════════════════════════════════════════ */}
      {tab === 'consolidado' && (
        <div className="space-y-4">
          <div className="glass-panel rounded-2xl p-4 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
            <div className="relative">
              <label className="text-xs font-semibold text-slate-500 uppercase tracking-wide block mb-1">Prestador (nombre o NIT)</label>
              {ipsSel ? (
                <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl border border-indigo-400 bg-indigo-50 dark:bg-indigo-900/30">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-slate-800 dark:text-slate-100 truncate">{ipsSel.nombre}</p>
                    <p className="text-[11px] text-slate-500">NIT {ipsSel.nit || '—'} · {ipsSel.contratos.size} contrato{ipsSel.contratos.size !== 1 ? 's' : ''} · {ipsSel.actas} acta{ipsSel.actas !== 1 ? 's' : ''}</p>
                  </div>
                  <button onClick={() => { setFIps(''); setFContrato(''); setIpsQ(''); }} className="text-slate-400 hover:text-red-500 text-xl font-bold leading-none" title="Quitar">×</button>
                </div>
              ) : (
                <>
                  <div className="relative">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
                    <input type="text" placeholder="— Todos — (escriba nombre, NIT o contrato)" value={ipsQ}
                      onChange={e => { setIpsQ(e.target.value); setShowIps(true); }}
                      onFocus={() => setShowIps(true)}
                      onBlur={() => setTimeout(() => setShowIps(false), 150)}
                      className={inputCls + ' pl-9'} />
                  </div>
                  {showIps && (
                    <ul className="absolute z-50 mt-1 w-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl max-h-64 overflow-y-auto custom-scroll">
                      {ipsLista.filter(e => coincideIps(e, ipsQ)).slice(0, 80).map(e => (
                        <li key={e.key} onMouseDown={() => { setFIps(e.key); setFContrato(''); setShowIps(false); setIpsQ(''); }}
                          className="px-3 py-2 cursor-pointer hover:bg-indigo-50 dark:hover:bg-indigo-900/30 border-b border-slate-100 dark:border-slate-700 last:border-0">
                          <p className="text-sm font-medium text-slate-800 dark:text-slate-100">{e.nombre}</p>
                          <p className="text-[11px] text-slate-500">NIT {e.nit || '—'}{e.municipio ? ` · ${e.municipio}` : ''} · {e.contratos.size} contrato{e.contratos.size !== 1 ? 's' : ''} · {e.actas} acta{e.actas !== 1 ? 's' : ''}</p>
                        </li>
                      ))}
                      {ipsLista.filter(e => coincideIps(e, ipsQ)).length === 0 && (
                        <li className="px-3 py-2 text-xs text-slate-400">Ningún prestador con actas coincide con "{ipsQ}".</li>
                      )}
                    </ul>
                  )}
                </>
              )}
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-500 uppercase tracking-wide block mb-1">Contrato</label>
              <select value={fContrato} onChange={e => setFContrato(e.target.value)} className={inputCls}>
                <option value="">— Todos{ipsSel ? ' los del prestador' : ''} —</option>
                {contratosLista.map(c => (
                  <option key={c.key} value={c.key}>
                    {c.texto}{ipsSel ? '' : ` — ${c.nombre}`} ({c.regimenes.size > 1 ? 'S y C' : c.regimenes.has('CONTRIBUTIVO') ? 'solo C' : 'solo S'})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-500 uppercase tracking-wide block mb-1">Período</label>
              <select value={fPeriodo} onChange={e => setFPeriodo(e.target.value)} className={inputCls}>
                <option value="">— Todos —</option>
                {opcionesTrim}
              </select>
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-500 uppercase tracking-wide block mb-1">Régimen</label>
              <select value={fReg} onChange={e => setFReg(e.target.value)} className={inputCls}>
                <option value="">— Ambos —</option>
                {allRegimenes.map(r => <option key={r} value={r}>{r}</option>)}
              </select>
            </div>
          </div>

          <div className="flex items-center justify-between">
            <span className="text-sm text-slate-500">
              {consolidado.length} acta{consolidado.length !== 1 ? 's' : ''}
              {!unificado && <span className="text-slate-400"> · elija un prestador o un contrato para ver el reporte unificado</span>}
            </span>
            <div className="flex gap-2">
              <button onClick={exportConsolidadoXlsx} disabled={consolidado.length === 0} className={btnXls}><Download className="h-3.5 w-3.5" /> Excel</button>
              <button onClick={() => printArea('rpt-consolidado', unificado ? `Reporte unificado — ${unificado.contrato ? `Contrato ${unificado.contrato} · ` : ''}${unificado.titulo} (NIT ${unificado.nit})` : 'Consolidado de Actas')} disabled={consolidado.length === 0} className={btnPdf}><Printer className="h-3.5 w-3.5" /> PDF</button>
            </div>
          </div>

          {consolidado.length === 0 ? (
            <p className="text-center text-slate-400 py-10">No hay actas con los filtros seleccionados.</p>
          ) : (
            <div id="rpt-consolidado" className="space-y-4">
              {unificado && (
                <div className="space-y-4">
                  <div className="rounded-2xl border border-indigo-200 dark:border-indigo-500/30 bg-indigo-50/60 dark:bg-indigo-500/5 p-4">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-indigo-600 dark:text-indigo-300">Reporte unificado {unificado.contrato ? 'del contrato' : 'del prestador'}</p>
                    <p className="text-lg font-bold text-slate-800 dark:text-white leading-tight">{unificado.contrato ? `${unificado.contrato} · ` : ''}{unificado.titulo}</p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      NIT {unificado.nit || '—'}{unificado.municipio ? ` · ${unificado.municipio}` : ''} · {unificado.contratos} contrato{unificado.contratos !== 1 ? 's' : ''} · {unificado.actas} acta{unificado.actas !== 1 ? 's' : ''}
                      {fPeriodo ? ` · ${etiquetaTrim(fPeriodo)}` : ''}{fReg ? ` · ${fReg}` : ' · ambos regímenes'}
                    </p>
                    <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {[
                        { t: 'Programado', v: unificado.programado.toLocaleString('es-CO'), c: 'text-slate-800 dark:text-white' },
                        { t: 'Ejecutado', v: unificado.ejecutado.toLocaleString('es-CO'), c: 'text-slate-800 dark:text-white' },
                        { t: '% Cumplimiento total', v: `${unificado.pct}%`, c: unificado.pct >= 80 ? 'text-emerald-600' : unificado.pct >= 50 ? 'text-amber-600' : 'text-red-600' },
                        { t: '% Promedio de actas', v: `${unificado.promedio}%`, c: unificado.promedio >= 80 ? 'text-emerald-600' : unificado.promedio >= 50 ? 'text-amber-600' : 'text-red-600' },
                      ].map(k => (
                        <div key={k.t} className="rounded-xl bg-white dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700 px-3 py-2">
                          <p className="text-[10px] uppercase font-semibold text-slate-500">{k.t}</p>
                          <p className={`text-xl font-bold ${k.c}`}>{k.v}</p>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-700">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="bg-slate-100 dark:bg-slate-800 text-xs uppercase text-slate-500">
                          <th className="px-3 py-2 text-left">Contrato</th>
                          <th className="px-3 py-2 text-left">Régimen</th>
                          {unificado.columnas.map(t => (
                            <th key={t.clave} className="px-3 py-2 text-center">
                              <div>{t.clave === SIN_TRIM ? 'Sin período' : `${t.codigo} ${t.ciclo}`}</div>
                              <div className="text-[9px] font-normal normal-case text-slate-400">{t.meses}</div>
                            </th>
                          ))}
                          <th className="px-3 py-2 text-right">Programado</th>
                          <th className="px-3 py-2 text-right">Ejecutado</th>
                          <th className="px-3 py-2 text-center">% Total</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {unificado.porContrato.map(g => {
                          const celdaTd = (c: Celda | undefined, k: string) => (
                            <td key={k} className="px-3 py-2 text-center" title={c ? c.actas.map(a => `${a.numero} · ${a.periodoEvaluado} · ${pctGlobal(a)}%`).join('\n') : ''}>
                              {c ? (
                                <span className={`px-1.5 py-0.5 rounded-full text-xs font-bold ${badge(pctDe(c.programado, c.ejecutado))}`}>
                                  {pctDe(c.programado, c.ejecutado)}%{c.actas.length > 1 ? <span className="font-normal"> ({c.actas.length})</span> : null}
                                </span>
                              ) : <span className="text-slate-300 text-xs">—</span>}
                            </td>
                          );
                          const subt = g.length > 1 ? sumaCeldas(g.map(f => f.celdas)) : null;
                          const subProg = g.reduce((s, f) => s + f.programado, 0), subEjec = g.reduce((s, f) => s + f.ejecutado, 0);
                          return (
                            <React.Fragment key={g[0].ck}>
                              {g.map(f => (
                                <tr key={f.ck + f.regimen} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                                  <td className="px-3 py-2 font-mono text-xs text-slate-700 dark:text-slate-200">{f.contrato}</td>
                                  <td className="px-3 py-2">
                                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${f.regimen === 'CONTRIBUTIVO' ? 'bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300' : 'bg-purple-100 text-purple-700 dark:bg-purple-500/20 dark:text-purple-300'}`}>{f.regimen}</span>
                                  </td>
                                  {unificado.columnas.map(t => celdaTd(f.celdas[t.clave], t.clave))}
                                  <td className="px-3 py-2 text-right text-xs font-mono">{f.programado.toLocaleString('es-CO')}</td>
                                  <td className="px-3 py-2 text-right text-xs font-mono">{f.ejecutado.toLocaleString('es-CO')}</td>
                                  <td className="px-3 py-2 text-center"><span className={`px-2 py-0.5 rounded-full text-xs font-bold ${badge(pctDe(f.programado, f.ejecutado))}`}>{pctDe(f.programado, f.ejecutado)}%</span></td>
                                </tr>
                              ))}
                              {subt && (
                                <tr className="bg-slate-50 dark:bg-slate-800/40 font-semibold">
                                  <td className="px-3 py-2 text-xs text-slate-600 dark:text-slate-300" colSpan={2}>Total contrato {g[0].contrato} (S + C)</td>
                                  {unificado.columnas.map(t => celdaTd(subt[t.clave], t.clave))}
                                  <td className="px-3 py-2 text-right text-xs font-mono">{subProg.toLocaleString('es-CO')}</td>
                                  <td className="px-3 py-2 text-right text-xs font-mono">{subEjec.toLocaleString('es-CO')}</td>
                                  <td className="px-3 py-2 text-center"><span className={`px-2 py-0.5 rounded-full text-xs font-bold ${badge(pctDe(subProg, subEjec))}`}>{pctDe(subProg, subEjec)}%</span></td>
                                </tr>
                              )}
                            </React.Fragment>
                          );
                        })}
                        <tr className="bg-indigo-50 dark:bg-indigo-500/10 font-bold border-t-2 border-indigo-200 dark:border-indigo-500/30">
                          <td className="px-3 py-2.5 text-xs text-indigo-800 dark:text-indigo-200" colSpan={2}>TOTAL {unificado.contrato ? 'CONTRATO' : 'PRESTADOR'}</td>
                          {unificado.columnas.map(t => {
                            const c = unificado.totalCol[t.clave];
                            return <td key={t.clave} className="px-3 py-2.5 text-center">{c ? <span className={`px-1.5 py-0.5 rounded-full text-xs font-bold ${badge(pctDe(c.programado, c.ejecutado))}`}>{pctDe(c.programado, c.ejecutado)}%</span> : <span className="text-slate-300 text-xs">—</span>}</td>;
                          })}
                          <td className="px-3 py-2.5 text-right text-xs font-mono">{unificado.programado.toLocaleString('es-CO')}</td>
                          <td className="px-3 py-2.5 text-right text-xs font-mono">{unificado.ejecutado.toLocaleString('es-CO')}</td>
                          <td className="px-3 py-2.5 text-center"><span className={`px-2 py-0.5 rounded-full text-xs font-bold ${badge(unificado.pct)}`}>{unificado.pct}%</span></td>
                        </tr>
                      </tbody>
                    </table>
                  </div>

                  <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-700">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="bg-slate-100 dark:bg-slate-800 text-xs uppercase text-slate-500">
                          <th className="px-3 py-2 text-left">Servicio</th>
                          <th className="px-3 py-2 text-right">Programado</th>
                          <th className="px-3 py-2 text-right">Ejecutado</th>
                          <th className="px-3 py-2 text-left min-w-[180px]">% Cumplimiento</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {unificado.servicios.map(sv => (
                          <tr key={sv.tipo}>
                            <td className="px-3 py-1.5 text-xs text-slate-700 dark:text-slate-200">{sv.tipo}</td>
                            <td className="px-3 py-1.5 text-right text-xs font-mono">{sv.programado.toLocaleString('es-CO')}</td>
                            <td className="px-3 py-1.5 text-right text-xs font-mono">{sv.ejecutado.toLocaleString('es-CO')}</td>
                            <td className="px-3 py-1.5 min-w-[180px]"><ProgressBar value={pctDe(sv.programado, sv.ejecutado)} /></td>
                          </tr>
                        ))}
                        <tr className="bg-indigo-50 dark:bg-indigo-500/10 font-bold">
                          <td className="px-3 py-2 text-xs text-indigo-800 dark:text-indigo-200">TOTAL</td>
                          <td className="px-3 py-2 text-right text-xs font-mono">{unificado.programado.toLocaleString('es-CO')}</td>
                          <td className="px-3 py-2 text-right text-xs font-mono">{unificado.ejecutado.toLocaleString('es-CO')}</td>
                          <td className="px-3 py-2 min-w-[180px]"><ProgressBar value={unificado.pct} /></td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Actas incluidas</p>
                </div>
              )}
              <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-700">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-slate-100 dark:bg-slate-800 text-xs uppercase text-slate-500">
                      <th className="px-3 py-3 text-left">N° Acta</th>
                      <th className="px-3 py-3 text-left">Prestador</th>
                      <th className="px-3 py-3 text-left">Régimen</th>
                      <th className="px-3 py-3 text-left">Período</th>
                      <th className="px-3 py-3 text-left">Fecha</th>
                      <th className="px-3 py-3 text-left min-w-[180px]">% Cumplimiento</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {consolidado.map(a => (
                      <tr key={a.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors">
                        <td className="px-3 py-2.5 font-mono text-xs text-indigo-600 dark:text-indigo-400 font-semibold">{a.numero}</td>
                        <td className="px-3 py-2.5">
                          <p className="font-semibold text-slate-800 dark:text-slate-100 text-xs leading-tight">{a.empresa}</p>
                          <p className="text-[10px] text-slate-400">NIT {a._nit || '—'} · {a.contrato}</p>
                        </td>
                        <td className="px-3 py-2.5">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${regDe(a) === 'CONTRIBUTIVO' ? 'bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300' : 'bg-purple-100 text-purple-700 dark:bg-purple-500/20 dark:text-purple-300'}`}>
                            {regDe(a)}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-xs text-slate-600 dark:text-slate-300 max-w-[200px]">
                          {a._trim && <span className="inline-block mb-0.5 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-bold text-slate-600 dark:text-slate-300">{a._trim.codigo} {a._trim.ciclo}</span>}
                          <div>{a.periodoEvaluado}</div>
                        </td>
                        <td className="px-3 py-2.5 text-xs text-slate-400">{a.fechaActa}</td>
                        <td className="px-3 py-2.5 min-w-[180px]"><ProgressBar value={a.pct} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ══ 2. RANKING ═════════════════════════════════════════════════════ */}
      {tab === 'ranking' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-sm text-slate-500">{ranking.length} prestador{ranking.length !== 1 ? 'es' : ''}</span>
            <div className="flex gap-2">
              <button onClick={exportRankingXlsx} disabled={ranking.length === 0} className={btnXls}><Download className="h-3.5 w-3.5" /> Excel</button>
              <button onClick={() => printArea('rpt-ranking', 'Ranking de Prestadores')} disabled={ranking.length === 0} className={btnPdf}><Printer className="h-3.5 w-3.5" /> PDF</button>
            </div>
          </div>

          {ranking.length === 0 ? (
            <p className="text-center text-slate-400 py-10">No hay actas registradas.</p>
          ) : (
            <>
              {/* Chart */}
              <div className="glass-panel rounded-2xl p-5">
                <p className="text-sm font-semibold text-slate-600 dark:text-slate-300 mb-4">% Promedio de Cumplimiento por Prestador</p>
                <ResponsiveContainer width="100%" height={240}>
                  <BarChart data={ranking.slice(0,15).map(e => ({ ...e, nombre: shortName(e.nombre) }))}
                    margin={{ top: 20, right: 10, left: 0, bottom: 70 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                    <XAxis dataKey="nombre" tick={{ fontSize: 10, fill: '#64748b' }} angle={-40} textAnchor="end" interval={0} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 10, fill: '#64748b' }} tickFormatter={v => `${v}%`} />
                    <Tooltip content={<CustomTooltip />} />
                    <Bar dataKey="pctAvg" radius={[6,6,0,0]} isAnimationActive={false}
                      label={{ position: 'top', fontSize: 10, fontWeight: 'bold', formatter: (v: number) => `${v}%` }}>
                      {ranking.slice(0,15).map((e, i) => (
                        <Cell key={i} fill={barColor(e.pctAvg)} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
                {/* Leyenda */}
                <div className="flex gap-4 justify-center mt-3 flex-wrap">
                  {[['#10b981','100%'],['#f59e0b','80–99%'],['#f97316','50–79%'],['#ef4444','< 50%']].map(([color, label]) => (
                    <div key={label} className="flex items-center gap-1.5 text-xs text-slate-500">
                      <div className="w-3 h-3 rounded-sm" style={{ backgroundColor: color }} />
                      {label}
                    </div>
                  ))}
                </div>
              </div>

              {/* Table */}
              <div id="rpt-ranking" className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-700">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-slate-100 dark:bg-slate-800 text-xs uppercase text-slate-500">
                      <th className="px-4 py-3 text-center w-10">#</th>
                      <th className="px-4 py-3 text-left">Prestador</th>
                      <th className="px-4 py-3 text-left">Régimen</th>
                      <th className="px-4 py-3 text-center cursor-pointer select-none" onClick={() => toggleSort('actas')}>
                        Actas <SortIcon col="actas"/>
                      </th>
                      <th className="px-4 py-3 text-left min-w-[200px] cursor-pointer select-none" onClick={() => toggleSort('pctAvg')}>
                        % Promedio <SortIcon col="pctAvg"/>
                      </th>
                      <th className="px-4 py-3 text-center cursor-pointer select-none" onClick={() => toggleSort('pctMin')}>
                        Mínimo <SortIcon col="pctMin"/>
                      </th>
                      <th className="px-4 py-3 text-center cursor-pointer select-none" onClick={() => toggleSort('pctMax')}>
                        Máximo <SortIcon col="pctMax"/>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {ranking.map((e, i) => (
                      <tr key={e.id} className={`hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors ${i === 0 ? 'bg-emerald-50/40 dark:bg-emerald-900/10' : ''}`}>
                        <td className="px-4 py-3 text-center"><Medal pos={i+1} /></td>
                        <td className="px-4 py-3">
                          <p className="font-semibold text-slate-800 dark:text-slate-100 text-sm leading-tight">{e.nombre}</p>
                          <p className="text-[10px] text-slate-400 font-mono">{e.contrato}</p>
                        </td>
                        <td className="px-4 py-3">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${e.regimen === 'CONTRIBUTIVO' ? 'bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300' : 'bg-purple-100 text-purple-700 dark:bg-purple-500/20 dark:text-purple-300'}`}>
                            {e.regimen}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-center text-sm font-medium text-slate-600 dark:text-slate-300">{e.actas}</td>
                        <td className="px-4 py-3 min-w-[200px]"><ProgressBar value={e.pctAvg} /></td>
                        <td className="px-4 py-3 text-center">
                          <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${badge(e.min)}`}>{e.min}%</span>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${badge(e.max)}`}>{e.max}%</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {/* ══ 3. POR PRESTADOR ═══════════════════════════════════════════════ */}
      {tab === 'prestador' && (
        <div className="space-y-4">
          <div className="glass-panel rounded-2xl p-4 space-y-2">
            <label className="text-xs font-semibold text-slate-500 uppercase tracking-wide block">Seleccionar Prestador</label>
            {selPrest ? (
              <div className="flex items-center gap-2 px-3 py-2 rounded-xl border border-indigo-400 bg-indigo-50 dark:bg-indigo-900/30">
                <div className="flex-1">
                  <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                    {prestadores.find(p => p.id === selPrest)?.nombre || actas.find(a => a.prestadorId === selPrest)?.empresa || selPrest}
                  </p>
                  <p className="text-xs text-slate-500">{prestadores.find(p => p.id === selPrest)?.contrato || actas.find(a => a.prestadorId === selPrest)?.contrato}</p>
                </div>
                <button onClick={() => { setSelPrest(''); setPrestSearch(''); }} className="text-slate-400 hover:text-red-500 text-xl font-bold leading-none">×</button>
              </div>
            ) : (
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
                <input type="text" placeholder="Buscar por nombre, NIT o contrato..."
                  value={prestSearch}
                  onChange={e => { setPrestSearch(e.target.value); setShowPS(true); }}
                  onFocus={() => setShowPS(true)}
                  onBlur={() => setTimeout(() => setShowPS(false), 150)}
                  className="w-full pl-9 pr-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500" />
                {showPS && allPrestadores.filter(p => coincidePrest(p, prestSearch)).length > 0 && (
                  <ul className="absolute z-50 mt-1 w-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl max-h-52 overflow-y-auto custom-scroll">
                    {allPrestadores.filter(p => coincidePrest(p, prestSearch)).map(p => (
                      <li key={p.id} onMouseDown={() => { setSelPrest(p.id); setShowPS(false); setPrestSearch(''); }}
                        className="px-3 py-2 cursor-pointer hover:bg-indigo-50 dark:hover:bg-indigo-900/30 border-b border-slate-100 dark:border-slate-700 last:border-0">
                        <p className="text-sm font-medium text-slate-800 dark:text-slate-100">{p.nombre}</p>
                        <p className="text-xs text-slate-500">NIT {p.nit || '—'} · {p.contrato} · {p.regimen}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>

          {selPrest && (
            <>
              <div className="flex items-center justify-between">
                <span className="text-sm text-slate-500">{prestActas.length} acta{prestActas.length !== 1 ? 's' : ''}</span>
                <div className="flex gap-2">
                  <button onClick={exportPrestadorXlsx} className={btnXls}><Download className="h-3.5 w-3.5" /> Excel</button>
                  <button onClick={() => printArea('rpt-prestador', `Cumplimiento: ${actas.find(a => a.prestadorId === selPrest)?.empresa||''}`)} className={btnPdf}><Printer className="h-3.5 w-3.5" /> PDF</button>
                </div>
              </div>

              {prestActas.length === 0 ? (
                <p className="text-center text-slate-400 py-10">No hay actas para este prestador.</p>
              ) : (
                <>
                  <div className="glass-panel rounded-2xl p-5">
                    <p className="text-sm font-semibold text-slate-600 dark:text-slate-300 mb-4">Evolución % Cumplimiento Global</p>
                    <ResponsiveContainer width="100%" height={200}>
                      <LineChart data={chartDataPrest} margin={{ top: 10, right: 10, left: 0, bottom: 5 }}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                        <XAxis dataKey="periodo" tick={{ fontSize: 9, fill: '#64748b' }} />
                        <YAxis domain={[0, 100]} tick={{ fontSize: 10, fill: '#64748b' }} tickFormatter={v => `${v}%`} />
                        <Tooltip content={<CustomTooltip />} />
                        <Line type="monotone" dataKey="pct" stroke="#6366f1" strokeWidth={2.5}
                          dot={{ r: 5, fill: '#6366f1', strokeWidth: 2, stroke: '#fff' }}
                          activeDot={{ r: 7 }} isAnimationActive={false} />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>

                  <div id="rpt-prestador" className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-700">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="bg-slate-100 dark:bg-slate-800 text-xs uppercase text-slate-500">
                          <th className="px-3 py-3 text-left">Período</th>
                          <th className="px-3 py-3 text-left">N° Acta</th>
                          <th className="px-3 py-3 text-left">Fecha</th>
                          {allServiceTypes.map(t => <th key={t} className="px-3 py-3 text-center text-[10px]">{t}</th>)}
                          <th className="px-3 py-3 text-center">% Global</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {prestActas.map(a => (
                          <tr key={a.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                            <td className="px-3 py-2.5 text-xs">{a.periodoEvaluado}</td>
                            <td className="px-3 py-2.5 font-mono text-xs text-indigo-600 dark:text-indigo-400">{a.numero}</td>
                            <td className="px-3 py-2.5 text-xs text-slate-400">{a.fechaActa}</td>
                            {allServiceTypes.map(t => {
                              const sv = a.servicios.find(s => s.tipo === t);
                              const p = sv ? pctSvc(sv.programado, ejecutadoServicio(sv)) : null;
                              return <td key={t} className="px-3 py-2.5 text-center">
                                {p !== null
                                  ? <span className={`px-1.5 py-0.5 rounded-full text-xs font-bold ${badge(p)}`}>{p}%</span>
                                  : <span className="text-slate-300 text-xs">—</span>}
                              </td>;
                            })}
                            <td className="px-3 py-2.5 text-center">
                              <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${badge(a.pct)}`}>{a.pct}%</span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </>
          )}
        </div>
      )}

      {/* ══ 4. POR PERÍODO ══════════════════════════════════════════════════ */}
      {tab === 'periodo' && (
        <div className="space-y-4">
          <div className="glass-panel rounded-2xl p-4">
            <label className="text-xs font-semibold text-slate-500 uppercase tracking-wide block mb-1">Seleccionar Período</label>
            <select value={selPeriodo} onChange={e => setSelPeriodo(e.target.value)} className={inputCls}>
              <option value="">— Seleccionar período —</option>
              {opcionesTrim}
            </select>
          </div>

          {selPeriodo && (
            <>
              <div className="flex items-center justify-between">
                <span className="text-sm text-slate-500">{periodoData.length} prestador{periodoData.length !== 1 ? 'es' : ''} evaluado{periodoData.length !== 1 ? 's' : ''}</span>
                <div className="flex gap-2">
                  <button onClick={exportPeriodoXlsx} disabled={periodoData.length === 0} className={btnXls}><Download className="h-3.5 w-3.5" /> Excel</button>
                  <button onClick={() => printArea('rpt-periodo', `Período: ${etiquetaTrim(selPeriodo)}`)} disabled={periodoData.length === 0} className={btnPdf}><Printer className="h-3.5 w-3.5" /> PDF</button>
                </div>
              </div>

              {periodoData.length === 0 ? (
                <p className="text-center text-slate-400 py-10">No hay actas para este período.</p>
              ) : (
                <>
                  <div className="glass-panel rounded-2xl p-5">
                    <p className="text-sm font-semibold text-slate-600 dark:text-slate-300 mb-4">% Cumplimiento — {etiquetaTrim(selPeriodo)}</p>
                    <ResponsiveContainer width="100%" height={240}>
                      <BarChart data={periodoData.map(a => ({ nombre: shortName(a.empresa), pct: a.pct }))}
                        margin={{ top: 20, right: 10, left: 0, bottom: 70 }}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                        <XAxis dataKey="nombre" tick={{ fontSize: 10, fill: '#64748b' }} angle={-40} textAnchor="end" interval={0} />
                        <YAxis domain={[0, 100]} tick={{ fontSize: 10, fill: '#64748b' }} tickFormatter={v => `${v}%`} />
                        <Tooltip content={<CustomTooltip />} />
                        <Bar dataKey="pct" radius={[6,6,0,0]} isAnimationActive={false}
                          label={{ position: 'top', fontSize: 10, fontWeight: 'bold', formatter: (v: number) => `${v}%` }}>
                          {periodoData.map((entry, i) => (
                            <Cell key={i} fill={barColor(entry.pct)} />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                    <div className="flex gap-4 justify-center mt-3 flex-wrap">
                      {[['#10b981','100%'],['#f59e0b','80–99%'],['#f97316','50–79%'],['#ef4444','< 50%']].map(([color, label]) => (
                        <div key={label} className="flex items-center gap-1.5 text-xs text-slate-500">
                          <div className="w-3 h-3 rounded-sm" style={{ backgroundColor: color }} />
                          {label}
                        </div>
                      ))}
                    </div>
                  </div>

                  <div id="rpt-periodo" className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-700">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="bg-slate-100 dark:bg-slate-800 text-xs uppercase text-slate-500">
                          <th className="px-4 py-3 text-center w-10">#</th>
                          <th className="px-4 py-3 text-left">Prestador</th>
                          <th className="px-4 py-3 text-left">Régimen</th>
                          <th className="px-4 py-3 text-left">N° Acta</th>
                          <th className="px-4 py-3 text-left">Fecha</th>
                          <th className="px-4 py-3 text-left min-w-[180px]">% Cumplimiento</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {periodoData.map((a, i) => (
                          <tr key={a.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors">
                            <td className="px-4 py-3 text-center"><Medal pos={i+1} /></td>
                            <td className="px-4 py-3">
                              <p className="font-semibold text-slate-800 dark:text-slate-100 text-xs leading-tight">{a.empresa}</p>
                              <p className="text-[10px] text-slate-400 font-mono">{a.contrato}</p>
                            </td>
                            <td className="px-4 py-3">
                              <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${(a.regimen||'') === 'CONTRIBUTIVO' ? 'bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300' : 'bg-purple-100 text-purple-700 dark:bg-purple-500/20 dark:text-purple-300'}`}>
                                {a.regimen||'SUBSIDIADO'}
                              </span>
                            </td>
                            <td className="px-4 py-3 font-mono text-xs text-indigo-600 dark:text-indigo-400">{a.numero}</td>
                            <td className="px-4 py-3 text-xs text-slate-400">{a.fechaActa}</td>
                            <td className="px-4 py-3 min-w-[180px]"><ProgressBar value={a.pct} /></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </>
          )}
        </div>
      )}

      {/* ══ 5. ESPECIALIDADES BÁSICAS ══════════════════════════════════════ */}
      {tab === 'especialidades' && (() => {
        const rows = espData[espView];
        const hasSomeData = rows.some(r => ESPECIALIDADES.some(e => r.esp[e.key].prog > 0));
        return (
          <div className="space-y-4">
            {/* Filters */}
            <div className="glass-panel rounded-2xl p-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="text-xs font-semibold text-slate-500 uppercase tracking-wide block mb-1">Período</label>
                <select value={espPeriodo} onChange={e => setEspPeriodo(e.target.value)} className={inputCls}>
                  <option value="">— Todos —</option>
                  {opcionesTrim}
                </select>
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-500 uppercase tracking-wide block mb-1">Régimen</label>
                <select value={espReg} onChange={e => setEspReg(e.target.value)} className={inputCls}>
                  <option value="">— Todos —</option>
                  {allRegimenes.map(r => <option key={r} value={r}>{r}</option>)}
                </select>
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-500 uppercase tracking-wide block mb-1">Agrupar por</label>
                <div className="flex rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 h-9">
                  {(['prestador', 'municipio', 'departamento'] as const).map(v => (
                    <button key={v} onClick={() => setEspView(v)}
                      className={`flex-1 text-xs font-medium transition-colors ${espView === v ? 'bg-indigo-600 text-white' : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700'}`}>
                      {v === 'prestador' ? 'Prestador' : v === 'municipio' ? 'Municipio' : 'Dpto.'}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between">
              <span className="text-sm text-slate-500">{rows.length} {espView}{rows.length !== 1 ? 'es' : ''}</span>
              <div className="flex gap-2">
                <button onClick={exportEspXlsx} disabled={!hasSomeData} className={btnXls}><Download className="h-3.5 w-3.5" /> Excel</button>
                <button onClick={() => printArea('rpt-especialidades', 'Especialidades Básicas')} disabled={!hasSomeData} className={btnPdf}><Printer className="h-3.5 w-3.5" /> PDF</button>
              </div>
            </div>

            {!hasSomeData ? (
              <div className="glass-panel rounded-2xl p-12 flex flex-col items-center gap-3 text-center border-2 border-dashed border-slate-300 dark:border-slate-700">
                <FileText className="h-10 w-10 text-slate-300 dark:text-slate-700" />
                <p className="text-slate-500 font-medium">No hay datos de especialidades básicas en las actas.</p>
                <p className="text-sm text-slate-400">Asegúrate de que los servicios incluyan Ginecología, Pediatría, Medicina Interna, Nutrición o Psicología.</p>
              </div>
            ) : (
              <>
                {/* Gráfica global por especialidad */}
                <div className="glass-panel rounded-2xl p-5">
                  <p className="text-sm font-semibold text-slate-600 dark:text-slate-300 mb-4">% Cumplimiento Global por Especialidad (ejecutado/programado)</p>
                  <ResponsiveContainer width="100%" height={200}>
                    <BarChart
                      data={ESPECIALIDADES.map(e => {
                        const totalProg = rows.reduce((s, r) => s + r.esp[e.key].prog, 0);
                        const totalEjec = rows.reduce((s, r) => s + r.esp[e.key].ejec, 0);
                        return { esp: e.key.split(' ')[0], pct: totalProg > 0 ? Math.min(Math.round(totalEjec / totalProg * 100), 100) : 0 };
                      })}
                      margin={{ top: 24, right: 10, left: 0, bottom: 5 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                      <XAxis dataKey="esp" tick={{ fontSize: 11, fill: '#64748b' }} />
                      <YAxis domain={[0, 100]} tick={{ fontSize: 10, fill: '#64748b' }} tickFormatter={v => `${v}%`} />
                      <Tooltip content={<CustomTooltip />} />
                      <Bar dataKey="pct" radius={[6,6,0,0]} isAnimationActive={false}
                        label={{ position: 'top', fontSize: 11, fontWeight: 'bold', formatter: (v: number) => `${v}%` }}>
                        {ESPECIALIDADES.map((e, i) => {
                          const totalProg = rows.reduce((s, r) => s + r.esp[e.key].prog, 0);
                          const totalEjec = rows.reduce((s, r) => s + r.esp[e.key].ejec, 0);
                          const p = totalProg > 0 ? Math.min(Math.round(totalEjec / totalProg * 100), 100) : 0;
                          return <Cell key={i} fill={barColor(p)} />;
                        })}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                  <div className="flex gap-4 justify-center mt-3 flex-wrap">
                    {[['#10b981','100%'],['#f59e0b','80–99%'],['#f97316','50–79%'],['#ef4444','< 50%']].map(([color, label]) => (
                      <div key={label} className="flex items-center gap-1.5 text-xs text-slate-500">
                        <div className="w-3 h-3 rounded-sm" style={{ backgroundColor: color }} />
                        {label}
                      </div>
                    ))}
                  </div>
                </div>

                {/* Tabla detallada */}
                <div id="rpt-especialidades" className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-700">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="bg-slate-100 dark:bg-slate-800 text-[11px] uppercase text-slate-500">
                        <th className="px-3 py-3 text-left">
                          {espView === 'prestador' ? 'Prestador' : espView === 'municipio' ? 'Municipio' : 'Departamento'}
                        </th>
                        {espView === 'prestador' && <th className="px-3 py-3 text-left">Dpto / Municipio</th>}
                        {espView === 'municipio'  && <th className="px-3 py-3 text-left">Departamento</th>}
                        {ESPECIALIDADES.map(e => (
                          <th key={e.key} className="px-3 py-3 text-center min-w-[130px]">{e.key}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-700/50">
                      {rows.map(row => (
                        <tr key={row.key} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30 transition-colors">
                          <td className="px-3 py-2.5">
                            <p className="font-semibold text-slate-800 dark:text-slate-100 text-xs leading-tight">{row.nombre}</p>
                            {espView === 'prestador' && <p className="text-[10px] font-mono text-slate-400">{row.contrato}</p>}
                            {espView === 'prestador' && (
                              <span className={`text-[10px] font-bold ${row.regimen === 'CONTRIBUTIVO' ? 'text-orange-500' : 'text-emerald-600'}`}>{row.regimen}</span>
                            )}
                          </td>
                          {espView === 'prestador' && (
                            <td className="px-3 py-2.5 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
                              {[row.departamento, row.municipio].filter(Boolean).join(' / ')}
                            </td>
                          )}
                          {espView === 'municipio' && (
                            <td className="px-3 py-2.5 text-xs text-slate-500 dark:text-slate-400">{row.departamento}</td>
                          )}
                          {ESPECIALIDADES.map(e => {
                            const p = espPct(row, e.key);
                            const { prog, ejec } = row.esp[e.key];
                            return (
                              <td key={e.key} className="px-3 py-2.5 text-center">
                                {p !== null ? (
                                  <div className="space-y-1">
                                    <ProgressBar value={p} />
                                    <div className="text-[9px] text-slate-400 text-center">{ejec} / {prog}</div>
                                  </div>
                                ) : (
                                  <span className="text-slate-300 dark:text-slate-600 text-xs">—</span>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                      {/* Fila de totales */}
                      <tr className="bg-slate-100 dark:bg-slate-800 font-bold">
                        <td className="px-3 py-2.5 text-xs text-slate-700 dark:text-slate-200"
                          colSpan={espView === 'departamento' ? 1 : 2}>
                          TOTAL GENERAL
                        </td>
                        {ESPECIALIDADES.map(e => {
                          const totalProg = rows.reduce((s, r) => s + r.esp[e.key].prog, 0);
                          const totalEjec = rows.reduce((s, r) => s + r.esp[e.key].ejec, 0);
                          const p = totalProg > 0 ? Math.min(Math.round(totalEjec / totalProg * 100), 100) : null;
                          return (
                            <td key={e.key} className="px-3 py-2.5 text-center">
                              {p !== null ? (
                                <div className="space-y-1">
                                  <ProgressBar value={p} />
                                  <div className="text-[9px] text-slate-500">{totalEjec} / {totalProg}</div>
                                </div>
                              ) : <span className="text-slate-300 text-xs">—</span>}
                            </td>
                          );
                        })}
                      </tr>
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        );
      })()}
    </div>
  );
}
