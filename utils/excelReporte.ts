// Hojas de Excel legibles para los reportes (SheetJS community: sin negritas ni colores,
// pero con título, filtros usados, anchos de columna, formato de miles y de porcentaje,
// autofiltro y una columna "Estado" con semáforo en texto).
import { utils, WorkBook, WorkSheet } from 'xlsx';

export type TipoCol = 'texto' | 'numero' | 'pct' | 'estado';
export type ColumnaXls = { titulo: string; tipo?: TipoCol; ancho?: number };
// Un valor puede llevar su propio formato (p. ej. una tabla de indicadores con números y porcentajes)
export type ValorXls = string | number | null | undefined | { v: number | string; tipo: TipoCol };
export type SeccionXls = {
  titulo?: string;            // título de la tabla (fila propia)
  columnas: ColumnaXls[];
  filas: ValorXls[][];
  totales?: ValorXls[][];     // filas de total al final (se ponen en mayúscula la primera celda)
  filtro?: boolean;           // autofiltro en el encabezado (una sola sección por hoja)
};

// Semáforo de cumplimiento (mismos cortes que la app: 100 / 80 / 50)
export const estadoCumplimiento = (p: number | null | undefined): string =>
  p === null || p === undefined || Number.isNaN(p) ? ''
    : p >= 100 ? '🟢 Cumple' : p >= 80 ? '🟡 80–99%' : p >= 50 ? '🟠 50–79%' : '🔴 Menos de 50%';

const FMT: Record<string, string> = { numero: '#,##0', pct: '0%' };

/** Arma una hoja: título, subtítulos, secciones (tablas) y notas al pie. */
export function crearHoja(def: { titulo: string; subtitulos?: string[]; secciones: SeccionXls[]; notas?: string[] }): WorkSheet {
  const aoa: (string | number | null)[][] = [];
  const formatos: { r: number; c: number; tipo: TipoCol }[] = [];
  const merges: { s: { r: number; c: number }; e: { r: number; c: number } }[] = [];
  const anchoCol: number[] = [];
  const nCols = Math.max(1, ...def.secciones.map(s => s.columnas.length));
  const medir = (c: number, txt: string) => { anchoCol[c] = Math.max(anchoCol[c] || 0, Math.min(60, txt.length + 2)); };
  const filaTitulo = (txt: string) => { aoa.push([txt]); merges.push({ s: { r: aoa.length - 1, c: 0 }, e: { r: aoa.length - 1, c: nCols - 1 } }); };

  filaTitulo(def.titulo.toUpperCase());
  (def.subtitulos || []).forEach(filaTitulo);
  let autofiltro: string | undefined;

  def.secciones.forEach(sec => {
    aoa.push([]);
    if (sec.titulo) filaTitulo(sec.titulo.toUpperCase());
    const rHead = aoa.length;
    aoa.push(sec.columnas.map(c => c.titulo));
    sec.columnas.forEach((c, i) => medir(i, c.titulo));
    const volcar = (fila: ValorXls[], esTotal: boolean) => {
      const r = aoa.length;
      aoa.push(fila.map((val, i) => {
        const col = sec.columnas[i] || { titulo: '' };
        let v: string | number | null = null;
        let tipo: TipoCol = col.tipo || 'texto';
        if (val && typeof val === 'object') { v = val.v; tipo = val.tipo; } else if (val !== undefined && val !== '') v = val as string | number | null;
        if (v === null || v === undefined) return null;
        if (tipo === 'pct' && typeof v === 'number') { formatos.push({ r, c: i, tipo }); medir(i, '100%'); return v / 100; }
        if (tipo === 'numero' && typeof v === 'number') { formatos.push({ r, c: i, tipo }); medir(i, v.toLocaleString('es-CO')); return v; }
        const txt = esTotal && i === 0 ? String(v).toUpperCase() : String(v);
        medir(i, txt);
        return txt;
      }));
    };
    sec.filas.forEach(f => volcar(f, false));
    (sec.totales || []).forEach(f => volcar(f, true));
    if (sec.filtro && sec.filas.length) {
      autofiltro = utils.encode_range({ s: { r: rHead, c: 0 }, e: { r: rHead + sec.filas.length, c: sec.columnas.length - 1 } });
    }
    sec.columnas.forEach((c, i) => { if (c.ancho) anchoCol[i] = c.ancho; });
  });

  if (def.notas?.length) { aoa.push([]); def.notas.forEach(filaTitulo); }

  const ws = utils.aoa_to_sheet(aoa);
  formatos.forEach(({ r, c, tipo }) => {
    const ref = utils.encode_cell({ r, c });
    const cell = ws[ref];
    if (cell && FMT[tipo]) cell.z = FMT[tipo];
  });
  ws['!merges'] = merges;
  ws['!cols'] = Array.from({ length: nCols }, (_, i) => ({ wch: Math.max(8, anchoCol[i] || 10) }));
  if (autofiltro) ws['!autofilter'] = { ref: autofiltro };
  return ws;
}

/** Hoja a partir de objetos (encabezado = clave). El tipo se deduce del nombre de la columna. */
export function hojaDesdeObjetos(titulo: string, subtitulos: string[], filas: Record<string, string | number>[], notas?: string[]): WorkSheet {
  const claves: string[] = [];
  filas.forEach(f => Object.keys(f).forEach(k => { if (!claves.includes(k)) claves.push(k); }));
  const tipoDe = (k: string): TipoCol =>
    /%|cumplimiento|promedio|m[ií]nimo|m[aá]ximo/i.test(k) && !/estado/i.test(k) ? 'pct'
      : /prog|ejec|n° actas|^actas$|cantidad|total/i.test(k) ? 'numero' : 'texto';
  const columnas: ColumnaXls[] = claves.map(k => ({ titulo: k, tipo: tipoDe(k) }));
  return crearHoja({
    titulo, subtitulos,
    secciones: [{ columnas, filas: filas.map(f => claves.map(k => f[k] as ValorXls)), filtro: true }],
    notas,
  });
}

// Nombre de hoja válido (sin : \ / ? * [ ] y máximo 31 caracteres)
export const nombreHojaXls = (x: string) => x.replace(/[:\\/?*[\]]/g, '-').slice(0, 31) || 'Hoja';
export function agregarHoja(wb: WorkBook, nombre: string, ws: WorkSheet) {
  utils.book_append_sheet(wb, ws, nombreHojaXls(nombre));
}
// Nombre de archivo sin caracteres raros; el nombre se acorta, el sufijo (fecha) se conserva completo
const limpioArchivo = (x: string) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');
export const nombreArchivoXls = (base: string, sufijo?: string) =>
  `${limpioArchivo(base).slice(0, 60) || 'Reporte'}${sufijo ? '_' + limpioArchivo(sufijo) : ''}.xlsx`;
