// Ported Logic Functions from original HTML
export function diffDays(a: Date, b: Date): number {
  return Math.floor((b.getTime() - a.getTime()) / 86400000);
}

export function edadDetallada(fn: string): string {
  if (!fn) return "";
  const f = new Date(fn);
  if (isNaN(f.getTime())) return "";
  const h = new Date();
  const days = diffDays(f, h);
  if (days < 0) return "";
  if (days < 30) return days + " días";
  const months = Math.floor(days / 30.4375);
  if (months < 24) return months + " meses";
  // years + months remainder
  const years = Math.floor(months / 12);
  const remM = months % 12;
  return years + " años" + (remM ? (" " + remM + " meses") : "");
}

export function edadMeses(fn: string): number | null {
  if (!fn) return null;
  const f = new Date(fn);
  if (isNaN(f.getTime())) return null;
  const h = new Date();
  return (h.getFullYear() - f.getFullYear()) * 12 + (h.getMonth() - f.getMonth());
}

export function edadAnios(fn: string): number | null {
  if (!fn) return null;
  const f = new Date(fn);
  if (isNaN(f.getTime())) return null;
  const h = new Date();
  let e = h.getFullYear() - f.getFullYear();
  if (h.getMonth() < f.getMonth() || (h.getMonth() === f.getMonth() && h.getDate() < f.getDate())) e--;
  return e;
}

export function grupoEtarioDesdeFN(fn: string): string {
  if (!fn) return "";
  const m = edadMeses(fn);
  const a = edadAnios(fn);
  if (m === null || a === null) return "";
  if (m <= 60) return "PRIMERA INFANCIA (0m-5a)";
  if (a <= 11) return "INFANCIA (6-11)";
  if (a <= 17) return "ADOLESCENCIA (12-17)";
  if (a <= 28) return "JÓVENES (18-28)";
  if (a <= 59) return "ADULTEZ (29-59)";
  return "VEJEZ (60+)";
}

// Actas "HIST-…" creadas por api/seed-actas.js: marcan períodos evaluados fuera de la app (sin servicios)
export const esActaHistorica = (a: any): boolean =>
  a?._placeholder === true || a?._placeholder === 'true' || /^HIST-/i.test(String(a?.numero || ''));

export function normalizeId(v: string | null | undefined): string {
  if (v === null || v === undefined) return "";
  let x = String(v).trim();
  // remove common prefixes like CC-, TI-, etc.
  x = x.replace(/^(CC|TI|RC|CE|PA|PE|CN|MS)[-\s]*/i, "");
  // keep alphanum
  x = x.replace(/[^0-9A-Za-z]/g, "");
  return x.toUpperCase();
}

export function parseDateFromLine(l: string): string {
  const m = l.match(/\b(\d{4}-\d{2}-\d{2})\b|\b(\d{2}\/\d{2}\/\d{4})\b/);
  if (!m) return "";
  return m[1] || m[2] || "";
}

// Mapa personalizado CUPS → Tipo de Servicio (tiene prioridad sobre el Maestro CUPS)
const CUPS_MAP_RAW: [string, string[]][] = [
  ["CONSULTA EXTERNA Y/O MEDICINA GENERAL", [
    "890201","890301","890501","890401","890209",
    "890309","890105","890112","890114","890101"
  ]],
  ["ODONTOLOGIA GENERAL", [
    "890203","890303","890103","990203","990112","990212","890703",
    "230103","230101","230102","230203","230201","230202","232104",
    "232101","232102","232103","232200","972200","232401","232402",
    "237301","237304","237305","241101","241102","241103","243201",
    "275201","275202","997105","870114","870440","870450","870451",
    "870452","870453","870454","870455","870456","870460"
  ]],
  ["ENFERMERIA", [
    "890205","890305","890605"
  ]],
  ["LABORATORIO CLINICO B y M", [
    // Asistencial
    "901001","901003","901101","901107","901232","901235","901236",
    "901237","901304","901305","901326","902204","902207","902208",
    "902210","902211","902216","902213","902214","902220","902221",
    "903801","903802","903809","903815","903816","903818","903822",
    "903895","903876","903840","903841","903842","903843","903844",
    "903845","903886","903862","903856","903857","903868","904508",
    "906215","906219","906220","906221","906222","906223","906225",
    "906249","906915",
    "907002","907003","907005","907008","907009","907106","911015","911016",
    // Especialidades
    "901002","A32117","901102","901206","901210","901213","901217",
    "902010","902011","902045","902047","902048","902049","902121",
    "902205","902206","902217","902218","902219","902223","902224",
    "903016","903426","903427","903436","903437","903438","903439",
    "903604","903605","903612","903613",
    "903805","903806","903810","903811","903812","903817","903819",
    "903820","903821","903823","903824","903828","903829","903835",
    "903836","903846","903854","903855","903859","903860","903861",
    "903863","903864","903865","903866","903867",
    "904004","904101","904103","904104","904105","904106","904107",
    "904108","904109","904201","904202","904203","904204",
    "904902","904904","904905","904906","904911","904912","904913",
    "904914","904920","904921","904922","904924","904925",
    "906001","906002","906040","906050",
    "906127","906128","906129","906130","906131","906132",
    "906207","906208","906211","906212","906213","906214","906216",
    "906217","906224","906241","906242","906243","906244","906245",
    "906246","906247","906248","906317","906318","906406",
    "906440","906441","906442","906458","906459","906460",
    "906462","906463","906464","906465",
    "906602","906603","906604","906605","906606","906610","906611","906625",
    "906810","906812","906826","906828","906831","906833","906834",
    "906835","906836","906858",
    "906905","906906","906907","906908","906910","906911","906913","906914",
    "907001","907004","907010","907011","907101","907102",
    "911001","911002","911003","911004","911007","911008","911009",
    "911010","911017","911018","911019","911020"
  ]],
  ["IMAGENOLOGIA BASICA (Rx)", [
    "870001","870003","870004","870101","870102","870103","870104",
    "870105","870107","870108","870112","870113","870131","871010",
    "871020","871030","871040","871050","871091","871111","871112",
    "871121","871129","872002","873111","873121","873122","873204",
    "873205","873206","873210","873313","873333","873335","873340",
    "873420","873423","873310","881401","881402","881332","883312",
    "881306","881302"
  ]],
  ["GINECOLOGIA", [
    "890250","890350"
  ]],
  ["MEDICINA INTERNA", [
    "890266","890366"
  ]],
  ["TAB", [
    "601T01","601T02","601T03","602T01","602T02","603T01"
  ]],
  ["URGENCIAS BC", [
    "5DS002"
  ]],
  ["HOSP BAJA COMPLEJIDAD", [
    "130B01","129B01","130B021"
  ]],
  ["PEDIATRIA", [
    "890283","890383","890483"
  ]],
  ["PSICOLOGIA", [
    "890208","890308"
  ]],
  ["NUTRICION", [
    "890206","890306"
  ]],
  // PAI — Programa Ampliado de Inmunización (AP)
  ["BCG (TUBERCULOSIS)", ["993102"]],
  ["HEPATITIS B PAI", ["993503"]],
  ["POLIO PAI", ["993501"]],
  ["PENTAVALENTE PAI", ["993130"]],
  ["ROTAVIRUS PAI", ["993512"]],
  ["NEUMOCOCO PAI", ["993106"]],
  ["INFLUENZA PAI", ["993104"]],
  ["SRP PAI", ["993522"]],
  ["FIEBRE AMARILLA PAI", ["993504"]],
  ["VARICELA PAI", ["993509"]],
  ["HEPATITIS A PAI", ["993502"]],
  ["DPT/TDAP PAI", ["993122"]],
  ["VPH PAI", ["993513"]],
  ["TD PAI", ["993120"]],
];

export const CUPS_TIPO_MAP: Record<string, string> = {};
for (const [tipo, codigos] of CUPS_MAP_RAW) {
  for (const c of codigos) {
    CUPS_TIPO_MAP[c] = tipo;
  }
}

export const TIPOS_SERVICIOS_DEFAULT = [
  "CONSULTA EXTERNA Y/O MEDICINA GENERAL",
  "ODONTOLOGIA GENERAL",
  "ENFERMERIA",
  "LABORATORIO CLINICO B y M",
  "IMAGENOLOGIA BASICA (Rx)",
  "GINECOLOGIA",
  "MEDICINA INTERNA",
  "TAB",
  "URGENCIAS BC",
  "HOSP BAJA COMPLEJIDAD",
  "MEDICAMENTOS",
  "PEDIATRIA",
  "PSICOLOGIA",
  "NUTRICION"
];

export const TIPOS_ASISTENCIAL = [
  "CONSULTA EXTERNA Y/O MEDICINA GENERAL",
  "ODONTOLOGIA GENERAL",
  "ENFERMERIA",
  "LABORATORIO CLINICO B y M",
  "IMAGENOLOGIA BASICA (Rx)",
  "GINECOLOGIA",
  "MEDICINA INTERNA",
  "TAB",
  "URGENCIAS BC",
  "HOSP BAJA COMPLEJIDAD",
  "MEDICAMENTOS",
];

export const TIPOS_ESPECIALIDADES = [
  "LABORATORIO CLINICO B y M",
  "PEDIATRIA",
  "GINECOLOGIA",
  "MEDICINA INTERNA",
  "NUTRICION",
  "PSICOLOGIA",
];

export const TIPOS_PAI = [
  "BCG (TUBERCULOSIS)",
  "HEPATITIS B PAI",
  "POLIO PAI",
  "PENTAVALENTE PAI",
  "ROTAVIRUS PAI",
  "NEUMOCOCO PAI",
  "INFLUENZA PAI",
  "SRP PAI",
  "FIEBRE AMARILLA PAI",
  "VARICELA PAI",
  "HEPATITIS A PAI",
  "DPT/TDAP PAI",
  "VPH PAI",
  "TD PAI",
];

export const TIPOS_CAPITA_AMPLIADA = [
  "CONSULTA EXTERNA Y/O MEDICINA GENERAL",
  "ODONTOLOGIA GENERAL",
  "ENFERMERIA",
  "LABORATORIO CLINICO B y M",
  "IMAGENOLOGIA BASICA (Rx)",
  "GINECOLOGIA",
  "MEDICINA INTERNA",
  "TAB",
  "URGENCIAS BC",
  "HOSP BAJA COMPLEJIDAD",
  "MEDICAMENTOS",
  "PEDIATRIA",
  "NUTRICION",
  "PSICOLOGIA",
];

// ── Períodos y contratos (compartido: App.tsx, Reportes y scripts/regimenes) ──
export const MESES_PERIODO = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
// Trimestres del ciclo de contratación (marzo 2026 – febrero 2027), igual que el panel de radicación
export const RAD_TRIMS = [
  { id: '1T', label: '1T',  anio: 2026, meses: [3],         mesesES: ['Marzo 2026'] },
  { id: '2T', label: '2T',  anio: 2026, meses: [4,5,6],     mesesES: ['Abril 2026','Mayo 2026','Junio 2026'] },
  { id: '3T', label: '3T',  anio: 2026, meses: [7,8,9],     mesesES: ['Julio 2026','Agosto 2026','Septiembre 2026'] },
  { id: '4T', label: '4T',  anio: 2026, meses: [10,11,12],  mesesES: ['Octubre 2026','Noviembre 2026','Diciembre 2026'] },
  { id: 'OS', label: 'O/S', anio: 2027, meses: [1,2],       mesesES: ['Enero 2027','Febrero 2027'] },
];
export const mesClave = (anio: number, mes: number) => `${anio}-${String(mes).padStart(2, '0')}`;

// Meses (AAAA-MM) que cubre el período de un acta, sin importar cómo se escribió:
// "Marzo 2026", "Abril 2026, Mayo 2026, Junio 2026", "Abril, Mayo y Junio 2026", "2T 2026", "O/S 2027"
export function mesesDePeriodo(texto: string): string[] {
  const t = String(texto || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const out = new Set<string>();
  const anios = t.match(/\b20\d{2}\b/g) || [];
  const anioDef = anios.length ? anios[anios.length - 1] : '2026';
  // Cada mes toma el primer año escrito después de él ("Abril, Mayo y Junio 2026")
  let sinAnio: number[] = [];
  (t.match(/[a-z]+|\d{4}/g) || []).forEach(tok => {
    const mi = tok === 'setiembre' ? 8 : MESES_PERIODO.indexOf(tok);
    if (mi >= 0) sinAnio.push(mi + 1);
    else if (/^20\d{2}$/.test(tok)) { sinAnio.forEach(m => out.add(`${tok}-${String(m).padStart(2, '0')}`)); sinAnio = []; }
  });
  sinAnio.forEach(m => out.add(`${anioDef}-${String(m).padStart(2, '0')}`));
  // Trimestres escritos como código: "1T 2026", "3T", "O/S"
  if (out.size === 0) {
    (t.match(/\b[1-4]\s*t\b/g) || []).forEach(code => {
      const tr = RAD_TRIMS.find(x => x.id === `${code[0]}T`);
      tr?.meses.forEach(m => out.add(mesClave(tr.anio, m)));
    });
    if (/\bo\s*\/?\s*s\b/.test(t)) RAD_TRIMS[4].meses.forEach(m => out.add(mesClave(RAD_TRIMS[4].anio, m)));
  }
  return [...out].sort();
}

export const normContrato = (x: any) => String(x || '').toUpperCase().replace(/[‐-―−]/g, '-').replace(/\s+/g, '');
export const normNit = (x: any) => String(x || '').replace(/\D/g, '').slice(0, 9);
// Identidad de un contrato sin importar cómo se escribió: letras + números ("ASB-44035-2026-025" = "ASB 44035-2026-25").
// Prefijos distintos (ASB / ASE / EB) son contratos distintos.
export const firmaContrato = (c: any) => {
  const n = normContrato(c);
  const nums = (n.match(/\d+/g) || []).map(Number);
  return nums.length ? `${n.replace(/[^A-Z]/g, '')}|${nums.join('-')}` : '';
};

// ── Cumplimiento de un acta: el mismo cálculo del acta impresa (ActaPreview) ──
// Ejecutado de un servicio = RIPS + renuencias + líneas vinculadas − duplicados excluidos.
export const ejecutadoServicio = (s: any): number =>
  Math.max(0, (Number(s?.ejecutado) || 0) + (Number(s?.renuencias) || 0) + (Number(s?.vinculados) || 0) - (Number(s?.duplicadosQuitados) || 0));
// Programado y ejecutado de un acta; el ejecutado de cada servicio se topa en su meta
export const totalesActa = (a: any): { programado: number; ejecutado: number } => {
  let programado = 0, ejecutado = 0;
  (Array.isArray(a?.servicios) ? a.servicios : []).forEach((s: any) => {
    const p = Number(s?.programado) || 0;
    programado += p;
    ejecutado += Math.min(ejecutadoServicio(s), p);
  });
  return { programado, ejecutado };
};
export const pctDe = (programado: number, ejecutado: number): number =>
  programado > 0 ? Math.min(Math.round((ejecutado / programado) * 100), 100) : 0;
export const pctCumplimientoActa = (a: any): number => { const t = totalesActa(a); return pctDe(t.programado, t.ejecutado); };

// ── Trimestre de evaluación de un acta (reportes) ──
const ABREV_MES: Record<string, number> = { ene: 1, feb: 2, mar: 3, abr: 4, may: 5, jun: 6, jul: 7, ago: 8, agos: 8, sep: 9, sept: 9, set: 9, oct: 10, nov: 11, dic: 12 };
// Como mesesDePeriodo, pero tolerante con lo que se digitó a mano: abreviaturas ("JUL,AGO,SEP",
// "Jul, Agos, Sept 2025") y textos sin año ("JULIO, AGOSTO Y SEPTIEMBRE"): ahí toma el año de la fecha
// del acta, y el anterior si los meses quedarían después de esa fecha (un período se evalúa cuando ya pasó).
export function mesesDePeriodoFlexible(texto: string, fechaRef?: string): string[] {
  const t = String(texto || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const mesDe = (tok: string): number => {
    if (tok === 'setiembre') return 9;
    const i = MESES_PERIODO.indexOf(tok);
    if (i >= 0) return i + 1;
    if (ABREV_MES[tok]) return ABREV_MES[tok];
    if (tok.length >= 3) { const j = MESES_PERIODO.findIndex(m => m.startsWith(tok)); if (j >= 0) return j + 1; }
    return 0;
  };
  const out = new Set<string>();
  let sinAnio: number[] = [];
  (t.match(/[a-z]+|\d{4}/g) || []).forEach(tok => {
    if (/^20\d{2}$/.test(tok)) { sinAnio.forEach(m => out.add(mesClave(Number(tok), m))); sinAnio = []; return; }
    const m = mesDe(tok);
    if (m) sinAnio.push(m);
  });
  if (sinAnio.length) {
    const anios = t.match(/\b20\d{2}\b/g);
    let anio = 2026;
    if (anios && anios.length) anio = Number(anios[anios.length - 1]);
    else {
      const f = String(fechaRef || '').match(/^(\d{4})-(\d{2})/);
      if (f) { anio = Number(f[1]); if (sinAnio.some(m => m > Number(f[2]))) anio -= 1; }
    }
    sinAnio.forEach(m => out.add(mesClave(anio, m)));
  }
  if (out.size === 0) return mesesDePeriodo(texto); // códigos 1T…4T / O/S
  return [...out].sort();
}
const TRIM_CODIGOS = ['1T', '2T', '3T', '4T', 'O/S'];
// Desde marzo 2026 (ciclo de contratación mar–feb): 1T = marzo, 2T = abr–jun, 3T = jul–sep, 4T = oct–dic,
// O/S = ene–feb del año siguiente. Antes (contratos 2025): trimestres de calendario y ene–feb 2026 = O/S 2025.
export function trimestreDeMes(anio: number, mes: number): { codigo: string; ciclo: number } {
  if (anio > 2026 || (anio === 2026 && mes >= 3)) {
    if (mes <= 2) return { codigo: 'O/S', ciclo: anio - 1 };
    if (mes === 3) return { codigo: '1T', ciclo: anio };
    return { codigo: mes <= 6 ? '2T' : mes <= 9 ? '3T' : '4T', ciclo: anio };
  }
  if (anio === 2026 && mes <= 2) return { codigo: 'O/S', ciclo: 2025 };
  return { codigo: mes <= 3 ? '1T' : mes <= 6 ? '2T' : mes <= 9 ? '3T' : '4T', ciclo: anio };
}
export type TrimestreActa = { clave: string; codigo: string; ciclo: number; orden: number; etiqueta: string; meses: string };
export function datosTrimestre(codigo: string, ciclo: number): TrimestreActa {
  const nuevo = ciclo >= 2026;
  const meses = codigo === '1T' ? (nuevo ? 'Marzo' : 'Enero, Febrero, Marzo')
    : codigo === '2T' ? 'Abril, Mayo, Junio'
    : codigo === '3T' ? 'Julio, Agosto, Septiembre'
    : codigo === '4T' ? 'Octubre, Noviembre, Diciembre'
    : `Enero, Febrero ${ciclo + 1}`;
  return { clave: `${ciclo}-${codigo}`, codigo, ciclo, orden: ciclo * 10 + TRIM_CODIGOS.indexOf(codigo), etiqueta: `${codigo} ${ciclo} · ${meses}`, meses };
}
// Trimestre en el que cae la mayor parte de los meses del período (null si el texto no tiene meses reconocibles)
export function trimestreDeActa(periodo: string, fechaRef?: string): TrimestreActa | null {
  const conteo: Record<string, { n: number; codigo: string; ciclo: number }> = {};
  mesesDePeriodoFlexible(periodo, fechaRef).forEach(mk => {
    const [y, m] = mk.split('-').map(Number);
    const t = trimestreDeMes(y, m);
    const k = `${t.ciclo}-${t.codigo}`;
    (conteo[k] = conteo[k] || { n: 0, ...t }).n++;
  });
  const mejor = Object.values(conteo).sort((x, y) => y.n - x.n || (y.ciclo * 10 + TRIM_CODIGOS.indexOf(y.codigo)) - (x.ciclo * 10 + TRIM_CODIGOS.indexOf(x.codigo)))[0];
  return mejor ? datosTrimestre(mejor.codigo, mejor.ciclo) : null;
}
