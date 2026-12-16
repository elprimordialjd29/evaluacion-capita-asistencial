# Evaluación Cápita Asistencial — Guía para Claude

## Qué es este proyecto

SPA (Single Page Application) en React + TypeScript desplegada en Vercel. Permite a DUSAKAWI EPSI evaluar el cumplimiento de metas asistenciales de prestadores de salud, procesando archivos RIPS (texto TXT y JSON) para generar actas de evaluación.

## Repositorios y despliegue

| Repositorio | Rama | Propósito |
|---|---|---|
| `chuvanegas/evaluacion-rips-2026` | `claude/general-improvements-TGzCd` | Desarrollo |
| `elprimordialjd29/evaluacion-capita-asistencial` | `main` | Producción (Vercel) |

- **URL producción:** `evaluacion-rips-2026.vercel.app`
- **Vercel:** auto-deploya desde `elprimordialjd29/evaluacion-capita-asistencial` rama `main`
- **SIEMPRE** hacer push a los dos repos en cada cambio

### Tokens de acceso (push sin proxy)
```bash
# chuvanegas (desarrollo) — token en el historial de la sesión Claude
git -c http.proxy="" -c https.proxy="" push \
  "https://<TOKEN_CHUVANEGAS>@github.com/chuvanegas/evaluacion-rips-2026.git" \
  claude/general-improvements-TGzCd

# elprimordialjd29 (producción Vercel) — token en el historial de la sesión Claude
git -c http.proxy="" -c https.proxy="" push --force \
  "https://<TOKEN_ELPRIMORDIALJD29>@github.com/elprimordialjd29/evaluacion-capita-asistencial.git" \
  claude/general-improvements-TGzCd:main
```

> El proxy del entorno bloquea pushes directos; usar siempre `-c http.proxy="" -c https.proxy=""`.
> Los tokens reales están en el historial de conversación de Claude — pedirlos al usuario si no están en contexto.

### Fix tracking ref tras push
Después de cada push con URL con token, el tracking ref puede quedar desconfigurado. Corregir con:
```bash
git fetch origin && git branch --set-upstream-to=origin/claude/general-improvements-TGzCd claude/general-improvements-TGzCd
```

---

## ⚠️ Seguridad (v2.28)
- `chuvanegas/evaluacion-rips-2026` y `chuvanegas/radicasion` son repositorios **públicos**. Nada de contraseñas, tokens ni llaves en archivos versionados (este CLAUDE.md incluido).
- Expuesto y pendiente de rotar por el usuario: contraseña de root del VPS (publicada aquí 15/09–10/11/2026), token de DuckDNS, contraseña admin de PocketBase (`services/supabaseClient.ts` y `api/*.js`) y token de radicación `x-token`.
- La contraseña admin de PocketBase viaja en el JavaScript del navegador: cualquiera que abra la app puede leerla. Arreglo propuesto: función serverless que guarde las credenciales en variables de entorno de Vercel y haga de intermediaria (requiere que el usuario cree las variables y luego cambie la contraseña). **No cambiar la contraseña de PocketBase antes de ese cambio**: la app dejaría de cargar datos.
- Desde sesiones en la nube no hay SSH al VPS (puerto 22 cerrado) ni salida a hosts no permitidos; no intentar rodear el proxy.

## Base de datos — PocketBase en VPS Contabo (v2.10+)

Desde v2.10 la app usa **PocketBase** en lugar de Supabase.

| Dato | Valor |
|---|---|
| **Servidor** | VPS Contabo — `207.180.243.127` |
| **Panel admin** | `https://evaluacion-db.duckdns.org/_/` |
| **API** | `https://evaluacion-db.duckdns.org` |
| **Admin email** | `jd_vanegas@hotmail.com` |
| **Colección** | `app_storage` (key-value JSON, 11 registros + respaldos `prestadores_respaldo_<fecha>` creados por scripts) |
| **SSL** | Let's Encrypt via nginx reverse proxy — renueva automáticamente |
| **DuckDNS token** | (fuera del repositorio — pedirlo al usuario) |

### Acceso SSH al VPS
```bash
ssh root@207.180.243.127
```
> ⚠️ Este repositorio es **público**: nunca escribir contraseñas, tokens ni llaves en este archivo ni en el código.
> La contraseña de root estuvo publicada aquí entre el 15/09 y el 10/11/2026 → debe cambiarse (`passwd`) y usar llave SSH.

### Servicios en el VPS
- **PocketBase**: `systemctl status pocketbase` — puerto 8090 interno
- **nginx**: reverse proxy con SSL en puerto 443 → proxea a 8090
- **certbot**: renovación automática de certificado (systemd timer)

### Estructura de app_storage
Cada key es un string; value es un array/objeto JSON:

| key | Contenido |
|---|---|
| `prestadores` | Array de todos los prestadores registrados |
| `actas` | Array de todas las actas generadas |
| `renuncias` | Array de renuencias/búsquedas fallidas |
| `appUsers` | Array de usuarios de la app |
| `funcionarios` | Array de funcionarios firmantes |
| `firmasGlobales` | Objeto con firmas globales del coordinador |
| `customCups` | Array de CUPS personalizados |
| `rips_dashboard_metas` | Metas globales por tipo de servicio |
| `rips_dashboard_scale` | Escala de meses actual |
| `rips_dashboard_registros` | Registros RIPS cargados (sesión) |
| `rips_dashboard_usuarios` | Mapa de usuarios detectados en RIPS |

### Cliente PocketBase (`services/supabaseClient.ts`)
Exporta `CloudStorage` con la misma interfaz que antes (Supabase):
- `CloudStorage.get(key)` — GET con filter por key
- `CloudStorage.set(key, value)` — upsert (GET para encontrar ID, luego PATCH o POST)
- `CloudStorage.getAll(keys[])` — GET con filter OR de múltiples keys

El token de admin se cachea 11 horas para evitar re-autenticación frecuente.

### Migración desde Supabase
Los datos de Supabase (`wczamyidhyqwtxvjgwgu.supabase.co`) fueron migrados a PocketBase el 2026-09-15. Supabase ya no se usa pero los datos siguen ahí como respaldo histórico.

---

## Arquitectura

```
App.tsx                  ← componente raíz, lógica principal (~4200+ líneas)
index.tsx                ← punto de entrada React
index.html               ← HTML con print CSS y portal de impresión
types.ts                 ← interfaces TypeScript (RipsRecord, Acta, Prestador, etc.)
components/
  ActaModal.tsx          ← formulario + Vista Previa + impresión de actas
  ReportesTab.tsx        ← tab de reportes y ranking CUPS/pacientes
utils/
  logic.ts               ← lógica de cálculo de metas y cumplimiento
services/
  storageService.ts      ← persistencia de sesión RIPS (registros grandes)
  supabaseClient.ts      ← cliente CloudStorage (ahora apunta a PocketBase)
public/
  logo-dusakawi.jpg      ← logo para el header del acta
```

---

## Flujo de datos principal

```
Archivos RIPS (TXT / JSON)
        ↓  processFiles()  en App.tsx
registros: RipsRecord[]        ← estado React (se acumula entre uploads)
        ↓  useMemo()
chartData / typeCount          ← conteo por tipo de servicio
        ↓
Dashboard → barra "Ejecutado (Real)"
```

### Estado clave en App.tsx
- `registros: RipsRecord[]` — todos los registros procesados, acumulados entre uploads
- `metas: ServiceTypeMeta[]` — metas mensuales por tipo de servicio del prestador activo
- `actas: Acta[]` — actas guardadas en PocketBase
- `detectedPrestadorId` — ID del prestador detectado en los archivos cargados
- `isAuditMode` — `true` cuando hay registros pero no hay prestador seleccionado
- `supabaseStatus` — estado del ping periódico a PocketBase (`'ok'|'error'|'checking'|'unknown'`)
- `expandedNits` — Set de NITs abiertos en la lista de prestadores (pestaña Prestadores)
- `dashExpandedNits` — Set de NITs abiertos en el panel Prestadores del Dashboard
- `selectedDashPrestador` — legacy (ya no se usa para selección en dashboard)
- `otrosLineas` — líneas de Otros Servicios (no cuentan); base de `urgVinculados` (v2.18)

---

## Parseo RIPS TXT (crítico — errores anteriores documentados)

### Formato archivo AM (Medicamentos)
Columnas separadas por coma, **índice 0-based**:

| Índice | Contenido |
|---|---|
| 0 | NIT prestador |
| 1 | Tipo documento (CC, TI…) |
| **2** | **Número documento paciente** ← `pacMed` |
| 3 | Número de cuenta |
| 4–5 | (vacíos) |
| **6** | **Fecha dispensación** (`2026-04-01 11:17`) ← `fechaMed` |
| 7 | Diagnóstico principal |
| 8 | Diagnóstico secundario |
| 9 | Código vía |
| **10** | **Código medicamento** ← `codMed` |
| **11** | **Nombre genérico** (truncado a 30 chars) ← `nombreMed` |
| 12–15 | Otros campos |
| **16** | **CantidadUnidadMedida** ← `cantidad` (loop `for q < cantidad`) |
| 17–24 | Otros campos |
| 25 | Consecutivo dentro factura |

### Bug corregido en v2.0 — Auto-detección falsa de USUARIOS
Los nombres de medicamento se truncan a **30 caracteres**. Algunos terminan en `M` o `F` suelto (ej: `"CLOPIDROGEL 75 mg (PLATEMAX) M"`), lo que disparaba falsamente el detector automático de sección USUARIOS.

**Fix:** La auto-detección de USUARIOS no corre cuando `section === "MEDICAMENTOS"`.

### Deduplicación de medicamentos
Clave de dedup: `${paciente}|${codMed}|${fecha}` — una dispensación única por paciente+código+fecha.

### Exclusión de OXÍGENO
Se excluyen líneas donde `nombreMed` coincide con `/OXIGENO|OXIGEN|GAS\s+MED|OXYGEN/i`.

### Detección de secciones (App.tsx ~línea 1265)
```
"ARCHIVO-MEDICAMENTOS" → section = "MEDICAMENTOS"
"ARCHIVO-OTROS SERVICIOS" → section = "SERVICIOS"
"ARCHIVO-USUARIOS" → section = "USUARIOS"
"ARCHIVO-URGENCIAS" → inUrgenciasSection = true
```

---

## Impresión / PDF de actas

- Botón "Imprimir / PDF" copia el HTML del acta a `#acta-print-portal`
- CSS en `index.html`: `@media print { #root { display: none } #acta-print-portal { display: block } }`
- El logo `logo-dusakawi.jpg` debe estar en `public/`

### Márgenes iguales en cualquier navegador (v2.34)
- Problema (23/11/2026): en un PC con Windows y Chrome el acta salía pegada al borde izquierdo y superior y cortada a la derecha; en el Mac (Brave) salía con márgenes. Causa: ese Chrome tenía **"Márgenes: Ninguno"** y papel A4, y el acta tenía ancho fijo (`maxWidth: 800px` > 794 px del A4) y no traía márgenes propios. Reproducido con el motor de impresión de Chrome (A4 sin márgenes: 0 mm y corte a la derecha).
- Arreglo: `@page { margin: 0 }` y cada página del acta va dentro de `.acta-hoja` (ActaModal: un envoltorio por página) con **10 mm de relleno** al imprimir y `box-decoration-break: clone` (si una página se pasa a otra hoja, la nueva también lleva márgenes). En impresión el acta toma el ancho del papel (`max-width: none`) y la gráfica (`.recharts-wrapper`/`.recharts-surface`) se encoge si no cabe. Fondo blanco forzado y colores exactos.
- Resultado medido (Playwright `page.pdf` + `pdftoppm`): 10 mm a cada lado en todas las hojas con Carta o A4 y márgenes "Predeterminado" o "Ninguno"; con observaciones muy largas la tercera hoja también conserva los 10 mm.
- En pantalla no cambia nada (`.acta-hoja` solo tiene estilos de impresión).

---

## Auditoría de urgencias, duplicados y renuencias en el acta (v2.18)

### Diagnóstico 25% → 15% → 8% (contrato ASB-44560-2026-09, Contributivo, 2T)
Verificado ejecutando el parser real de `processFiles` sobre los 3 TXT de radicación (abr/may/jun):
- Los RIPS contienen: LAB 10, IMAGEN 1, TAB 2, URGENCIAS 10, HOSP 0 → **23/276 = 8%**. **Cero duplicados** (ninguna combinación paciente+servicio+fecha se repite).
- El acta del **15%** tenía URGENCIAS = 29: las 10 reales + **19 líneas de Otros Servicios** (insumos MAT…, sala de observación 5DSB01) contadas como urgencia por el bug de `inUrgenciasSection` (no se cerraba; las líneas de Otros Servicios caían en el handler de urgencias porque se evalúa antes que `inAtSection`). Los traslados 601T02 no se afectaban porque los procesa el pre-scan `atLineSet`.
- No eran duplicados de múltiples radicaciones (la explicación de v2.17 era incorrecta).

### Carga sin filtrar + revisión de duplicados
- `processFiles` ya **no filtra** duplicados: `setRegistros(prev => [...prev, ...newRegistros])`. Solo MEDICAMENTOS mantiene su `medDupSet` (la cantidad genera copias legítimas).
- `duplicatesList` (useMemo) ahora incluye **todos los tipos excepto MEDICAMENTOS** (`TIPOS_SIN_DUPLICADOS = ['MEDICAMENTOS']`; antes excluía también URGENCIAS y HOSP, por eso nunca se veían). Cada item lleva `tipo`.
- `ActaModal` recibe `duplicates` + `onLimpiarDuplicados`:
  - Banner naranja `DuplicatesBanner` con lista (paciente, servicio, fecha, copias) y botón **"Quitar duplicados"** → limpia `registros` y recalcula `ejecutado` del acta.
  - En la columna RIPS se muestra **"incl. N dup."** por servicio cuando el conteo incluye repetidos.

### Duplicados por servicio (v2.21 — igual que vinculados de Urgencias)
- Aplica a **todos los servicios y todos los prestadores** (excepto MEDICAMENTOS). En contratos PAI los duplicados de cada vacuna se agrupan en la fila `PAI`.
- Columna RIPS: número **único** (`ejecutado − copias extra`) + enlace **"+N duplicados"** + casilla **"Sumar (k/N)"** (marca/desmarca todas; estado intermedio si es parcial).
- El enlace abre la lista del servicio (paciente, fecha, código, descripción, veces, suma) con casilla por grupo y casilla "todas". **Por defecto todas marcadas** (los RIPS se cuentan completos); se desmarcan las que la auditoría no acepta.
- **No borra registros**: se guarda en el acta `duplicadosQuitadosSel` (ids `paciente|cups|fecha`) y `duplicadosQuitados` (copias extra excluidas). `totalEjecutado = ejecutado + renuencias + vinculados − duplicadosQuitados` (también en Vista Previa/PDF). Reversible en cualquier momento.
- Banner superior: resumen (se cuentan / excluidas), "Ver detalle", **"Excluir todas"** y **"Contar todas"**. Se eliminó el antiguo `quitarDuplicados` de App.tsx que borraba registros.

### Renuencias editables en el acta
- `ActaServicio` agrega `renuencias?: number` y `vinculados?: number`. `ejecutado` = conteo RIPS puro.
- `handleGenerarActa` toma `ejecutado` de `typeCount` (ya no de `chartData`, que mezclaba renuencias).
- **Desde v2.20 `renuencias` sale de los registros de la pestaña Renuencias** (`renuncias` filtradas por contrato o NIT + régimen + `tipoServicio` + mes contenido en `periodoEvaluado` del acta), igual que el preview de radicación. Antes venía de `metas[].renuencias` (números manuales del Dashboard, persistidos en `rips_dashboard_metas`), que se arrastraban de un prestador a otro (ej. 7 en ENFERMERIA y 1 en IMAGEN en ANASHIWAYA sin renuncias registradas). En el acta el valor sigue siendo editable.
- Tabla del Formulario: **Programado | RIPS | Renuencias (input rosado) | Total | %**.
- `totalEjecutado(srv) = ejecutado + renuencias + vinculados`; `pct()`, `ejec()` y la Vista Previa/PDF (`getLiveEjec`) lo usan.

### Líneas de Otros Servicios vinculadas a urgencias
- Nuevo estado `otrosLineas` (App.tsx): cada línea de la sección OTROS SERVICIOS se guarda aparte (no suma a ningún servicio). Código = columna `fecha + 2` (formato AT: `…,fecha,tipoServicio,código,nombre,cantidad,…`). Se limpia cuando `registros` queda vacío.
- `urgVinculados` (useMemo): líneas de `otrosLineas` con mismo `paciente|fecha` que una urgencia, excluyendo traslados `\d{3,4}T\d{2}`.
- En el acta, fila URGENCIAS BC: **"+N vinculados"** (abre lista paciente/fecha/código/descripción) y casilla **"Sumar"** → guarda `srv.vinculados = N`. Ej. ASB-44560-2026-09 2T: sin sumar 8%, sumando 19 → 15%.
- **v2.19 — selección por línea:** la lista tiene una casilla por línea y una casilla "todas" en el encabezado. "Sumar (k/N)" en la fila de Urgencias marca o desmarca todas (queda en estado intermedio si es parcial). Se guarda `srv.vinculadosSel` (claves `paciente|fecha|código|índice`) y `srv.vinculados = vinculadosSel.length`. Actas anteriores sin `vinculadosSel`: si `vinculados >= N` se muestran todas marcadas.

### Fix fecha de urgencias
La fecha de ingreso viene pegada al código del prestador (`4456000345072026-05-05 19:31`), así que `\b(\d{4}-…)\b` la saltaba y tomaba la de egreso. Ahora se usa la primera fecha sin `\b`: `l.match(/(\d{4}-\d{2}-\d{2})/)`.

### Verificar el parser sin navegador
Extraer de App.tsx el bloque entre `const getTipo = (cups: string): string =>` y `// Detectar prestador desde nombre de archivos TXT`, envolverlo en una función con `ripsFiles` simulados (`text: async () => readFileSync(p,'latin1')`), empaquetar con `npx esbuild --bundle --platform=node` y ejecutar con node. Requiere `npm install`.

---

## Deduplicación de RIPS y revisión de actas (v2.17)

> ⚠️ La dedup automática y la explicación de "29 urgencias = duplicados de radicaciones" de esta sección fueron **reemplazadas en v2.18** (ver sección anterior).

### Deduplicación por paciente+cups+fecha

El flujo de radicación descarga los archivos TXT combinando TODAS las radicaciones presentadas para un período (radicación 1, 2, 3…). Esto resulta en que los mismos encuentros clínicos aparecen varias veces (e.g., 29 líneas de urgencias para 10 encuentros reales).

**Lógica de dedup en `processFiles` (App.tsx ~línea 1912):**
- Para **MEDICAMENTOS**: dedup propio (`medDupSet`) dentro de `processFiles`, por `paciente|cups|fecha` — una dispensación única por código+fecha.
- Para el **resto de tipos** (urgencias, laboratorio, TAB, imagen, etc.): dedup global en `setRegistros` por `paciente|cups|fecha`. Elimina registros idénticos acumulados de múltiples radicaciones.
- La clave de urgencias usa `cups = 'URGBC'` (código interno, no CUPS real).

**Aviso al usuario:** si se filtran duplicados, el mensaje de éxito lo indica:
> "Añadidos 10 registros únicos · ⚠️ 19 duplicados filtrados (misma paciente+servicio+fecha de múltiples radicaciones)"

### Fix toggle de sección URGENCIAS (`inUrgenciasSection`)

**Bug anterior:** `inUrgenciasSection = true` siempre (header abre Y cierra ambos igual). Con múltiples radicaciones en un TXT, el header de cierre no apagaba la sección.

**Fix v2.17:** Toggle `inUrgenciasSection = !inUrgenciasSection`. También se añadió reset explícito (`inUrgenciasSection = false`) al entrar a MEDICAMENTOS, USUARIOS y OTROS SERVICIOS. Esto asegura que solo las líneas dentro de cada bloque ARCHIVO-URGENCIAS se cuenten como urgencias.

```javascript
// ANTES (bug):
inUrgenciasSection = true;  // nunca se apagaba con el header de cierre

// DESPUÉS (fix):
inUrgenciasSection = !inUrgenciasSection;  // toggle: abre y cierra
// + en MEDICAMENTOS, USUARIOS, OTROS SERVICIOS:
inUrgenciasSection = false;
```

### Modal de revisión para actas (manual y automático)

**Antes v2.17:** `handleGenerarActa` hacía `setInlineActa(newActa); setActiveTab('actas')` — navegaba directamente a la pestaña Actas. El flujo automático no daba opción de revisar antes de guardar.

**Desde v2.17:** `handleGenerarActa` hace `setEditingActa(newActa); setShowActaModal(true)` — abre el **ActaModal flotante** para revisión. Tanto el flujo **manual** (carga de RIPS + "Generar Acta") como el **automático** (radicación → "Procesar y Generar Acta") muestran el mismo modal con:
- Gráfica de cumplimiento
- Tabla de servicios con % por tipo
- Campos editables (el usuario puede corregir valores antes de guardar)
- Botón "Guardar" → añade a `actas` → auto-save a PocketBase
- Botón "X" → cierra sin guardar

### Badge y panel "Listos para evaluar" — fixes v2.17

- `trimActa()` ya detectaba actas manuales y automáticas (usa `actas` de estado → todas las actas guardadas, sin importar cómo se crearon).
- **Badge de pendientes** (useEffect ~línea 665): añadidas dependencias `actas` y `prestadores` → el conteo se actualiza en tiempo real al guardar nuevas actas.
- **Filtro de contratos**: el badge ahora filtra solo contratos registrados en la app (`prestadores.some(p => p.contrato === c.contrato)`), igual que el panel visual. Antes podía mostrar contratos de otras EPSI.

---

## Módulo Radicación — "Listos para evaluar" (v2.16)

Panel en el Dashboard (solo visible para admin) que muestra contratos pendientes de evaluación cruzando datos de `radicacion.vercel.app` con las actas guardadas.

### Reglas críticas
- **Solo se muestran contratos registrados en la app.** Filtro: `prestadores.some(p => p.contrato === c.contrato || String(p.nit) === String(c.nit))`. Sin este filtro aparecen contratos de otras EPSI en los datos de radicación.
- **Trimestre completo:** los 3 meses del trimestre deben tener registros en radicación (`trimCompleto`).
- **Sin acta existente:** se omiten trimestres que ya tienen acta para ese contrato+régimen+período (`trimActa`).
- **Radicación con datos:** contratos sin ninguna radicación no aparecen.

### Reglas únicas de pendientes (v2.27)
Antes había 4 cálculos distintos (panel, Estado Global, alerta de pendientes y `api/check-pending.js`) que no coincidían. Ahora todos usan las mismas funciones (App.tsx, nivel componente):
- `radEstadoMes(contrato, anio, mesAtencion, reg)` → `'ok' | 'sin_radicar' | 'en_cero'`, usando `mesesAtencionRegistro(r)` (v2.28):
  1. Si el registro trae `fecha_min`/`fecha_max` de las atenciones (2026–2027, máximo 3 meses de diferencia) → esos meses. Cubre radicaciones tardías (atenciones de septiembre radicadas en noviembre).
  2. Si no → `periodo_mes - 1` (supuesto de facturación: la atención del mes M llega en la factura de M+1; el 29/10 ya había chips 3T, que con este supuesto requieren `periodo_mes` 10).
  - Cuenta si algún conteo (`n_usuarios`, `n_servicios`, `meses_rips`) es > 0; si el registro no trae conteos, solo si tiene `recepcion`, `radicacion` o `fecha_min`.
  - **Confirmado con datos reales (10/11/2026, sesión de diagnóstico en el entorno `evaluacion-rips-2026`):** en `/api/evaluar`, `periodo_mes` = **mes de facturación = mes de atención + 1** (1.289 de 1.290 registros con fechas: `periodo_mes = mes(fecha_min) + 1`). En `/api/rips-ext`, el parámetro `mes` es el mes de **atención** (archivo `atenciones_AAAA-MM`, entrega la recepción cuyo `periodo_mes` es mes+1). Ej.: ASB-44560-2026-09 RC, recepción 583362: `periodo_mes` 5, atenciones 2026-04-12..29.
  - Campos de `registros`: contrato, estado, factura, fecha_max, fecha_min, fecha_recepcion, fuente, ips, meses_rips, n_servicios, n_usuarios, periodo_anio, periodo_mes, primera_vez, radicacion, recepcion, regimen, valor. Los registros "Cápita inicial (RIPS en cero)" tienen `periodo_mes` 3 sin fechas ni conteos.
  - El tablero del módulo de radicación muestra los meses por **mes de factura**: "Septiembre ✓" allí = atenciones de agosto. Por eso un contrato puede verse con "3T" allá y no estar completo aquí (ej. SUMINFARMA MDC-44001-2026-15 RS: atenciones mar–ago radicadas, falta septiembre).
  - El bot público `chuvanegas/radicasion` (v0.2.0) es una versión anterior: no tiene `/api/evaluar` ni `/api/rips-ext`.
- `radTrimCompleto`, `radActaDeTrim(contrato, nit, reg, t)` (busca por **meses** con `mesesDePeriodo`, prefiere la real sobre la histórica), `radContratoRegistrado(c)`.
- **Un acta cuenta solo para SU contrato** (`actaEsDeContrato`): por contrato normalizado, o mismo NIT con los mismos números (`simContrato >= 3`, compara números: `04` = `4`). Por NIT sin contrato solo si el NIT tiene un único contrato en radicación. Antes cualquier acta del NIT servía: SUMINFARMA (NIT 901556821) tiene Uribia MDC-44847-2026-12 y Riohacha MDC-44001-2026-15, y el 3T de Uribia ocultaba el 3T de Riohacha.
- Contratos incluidos: `radContratoRegistrado` (mismo número normalizado, o mismo NIT con los mismos números). Antes exigía el texto exacto.
- `api/check-pending.js` replica estas reglas en JS (mantenerlas iguales).
- **Diagnóstico en el buscador:** los contratos que coinciden con la búsqueda pero no están en la lista muestran por régimen y trimestre: `✓ acta`, `listo`, o `faltan Sep (factura Oct sin radicar)` / `(RIPS en cero)`, más la línea **"Facturas radicadas: Abr · May · …"** tal como las guarda radicación. Si no está registrado: "No registrado en la app".
- **"Validar prestadores"** (botón del panel, v2.29): por cada registro de prestador de la app muestra los 12 meses de **atención** (mar 2026–feb 2027: ✓ radicado, 0 en cero, · sin radicar), los trimestres (verde = con acta, azul = listo), y observaciones: contrato no encontrado en radicación (con los contratos que sí tiene ese NIT), contrato escrito distinto, régimen sin radicaciones, registro duplicado en la app. Arriba, los contratos radicados con datos de NIT registrados que no tienen su registro (contrato + régimen) en la app; al final, contratos de radicación cuyo NIT no está en la app. Filtro y "Solo con observaciones".
- **Datos frescos:** `/api/evaluar` se recarga cada 15 min y al volver a la pestaña del navegador (si pasaron > 5 min). Antes solo cada 12 horas.
- Verificado en navegador (Playwright con PocketBase y radicación simulados): 13 actas → 7, Riohacha 3T aparece, el buscador explica Uribia.

### Prestador por contrato + régimen (v2.23 → v2.25)
- **Cada régimen es un registro de prestador aparte con sus propias metas** (el subsidiado siempre tiene metas mayores que el contributivo). Nunca usar las metas de un régimen para el otro.
- En radicación ambos regímenes suelen venir con el **mismo número de contrato**, pero el registro de la app puede tenerlo escrito distinto (espacios, guiones, prefijo, dígito de verificación en el NIT…).
- `matchPrestadorRad(contrato, nit, reg)` (App.tsx) devuelve `{ p, modo, candidatos }`:
  1. `exacto` — contrato normalizado (`normContrato`: mayúsculas, sin espacios, guiones unicode → `-`) + régimen.
  2. `nit` — mismo NIT (`normNit`: solo dígitos, primeros 9) + régimen; si hay varios contratos se elige el más parecido (`simContrato`: grupos de dígitos iguales en la misma posición). Ej. JEKEET tiene 2 contratos por régimen.
  3. `otroRegimen` — solo si no existe ningún registro del régimen: usa el del otro régimen y el preview muestra aviso.
  4. `ninguno`.
  `findPrestadorRad` = `matchPrestadorRad(...).p`. Lo usan los chips de trimestre, `doEvalDirect`, "Período personalizado" (`radSelector.pFound` conserva la elección del preview) y `handleEvaluar`.
- Preview: selector **"Metas del contrato registrado"** con todos los registros del contrato/NIT (contrato · régimen) para elegir manualmente; aviso azul si se emparejó por NIT con otro número de contrato; aviso ámbar si se usa el otro régimen o si ambos regímenes tienen metas idénticas.
- Verificado con prueba unitaria (8 casos) extrayendo las funciones de App.tsx y ejecutándolas con node.
- v2.24: el botón "Sí, crear {régimen complementario}" ya no copia las metas (inicia en cero).

### Refs de control (evitan stale closure / async React)
| Ref | Propósito |
|---|---|
| `radForcedPrestId` | Fuerza el prestador detectado tras processFiles (evita que NIT de otro prestador sobreescriba) |
| `radForcedReg` | Fuerza el régimen ('SUBSIDIADO'/'CONTRIBUTIVO') en handleGenerarActa |
| `radForcedScale` | Fuerza el número de meses (evita auto-detección por fechas de registros que incluyen mes anterior) |
| `radPeriodoOverride` | Texto del período para el acta cuando periodoTexto está vacío (RIPS sin registros) |
| `radPendingActa` | `{pFound, reg}` — dispara handleGenerarActa en el useEffect de registros |

### Flujo de descarga y procesamiento
1. Clic en chip de trimestre → `setRadPreview({c, reg, t, pFound})` — preview con metas y renuencias
2. Clic "Descargar RIPS y evaluar" → `doEvalDirect()` → descarga TXT de `radicacion.vercel.app/api/rips-ext` → `setRadFilesReady`
3. Botón "Procesar y Generar Acta" en radFilesReady → setea refs (`radForcedPrestId`, `radForcedReg`, `radForcedScale`, `radPeriodoOverride`, `radPendingActa`) → `processFiles` → useEffect dispara `handleGenerarActa`
4. Reintento automático: errores 5xx se reintentan 1 vez tras 2.5s; si falla, el mes se omite con aviso

### Diagnóstico con datos reales
El entorno cloud **Default** no permite salir a `radicacion.vercel.app` ni a `evaluacion-db.duckdns.org` (el proxy responde 403). Existe el entorno personal **`evaluacion-rips-2026`** (creado 10/11/2026) que permite exactamente esos dos hosts y corre `npm install` al iniciar: abrir las sesiones de este repo en ese entorno para revisar datos reales (solo lectura; no escribir en PocketBase sin confirmación).

### Endpoint radicación
- `GET https://radicacion.vercel.app/api/evaluar` — lista contratos y registros (header `x-token: DUSAKAWI-RIPS-2026`)
- `GET https://radicacion.vercel.app/api/rips-ext?contrato=X&anio=Y&mes=Z&regimen=RS&formato=txt` — descarga RIPS TXT

---

## Actas de Evaluación

- Guardadas en PocketBase (`app_storage` key `actas`) vía `CloudStorage.set`
- `ActaServicio.ejecutado` viene del conteo de `registros` filtrados por tipo
- El botón "Recalcular Servicios" actualiza los valores ejecutados con los RIPS cargados
- El aviso "NO se guardará automáticamente" solo aparece en pestaña **Formulario**
- **Guardar no cierra la ventana (v2.22).** `handleSaveActa` ya no hace `setShowActaModal(false)`. En `ActaModal`:
  - `savedJson` guarda el acta al momento de guardar; `guardada = savedJson === JSON.stringify(acta)`. El botón pasa a **"✓ Guardada"** (verde) y aparece la barra verde "Acta guardada" con **"Imprimir / PDF ahora"**. Si se edita después, la barra cambia a "Hay cambios sin guardar".
  - `impresa` se marca al ejecutar `window.print()`. Imprimir sin guardar sigue preguntando si se desea guardar primero.
  - Cerrar (X) pide confirmación si hay cambios sin guardar o si el acta está guardada pero no impresa.
  - `onSave` puede devolver `false` (p. ej. el usuario canceló el reemplazo de un acta duplicada en `handleSaveInlineActa`); en ese caso no se marca como guardada.

### Deduplicación de actas (`deduplicarActas`) — v2.15 → v2.27
Función de módulo en App.tsx. Corre en carga inicial, sync y poll; si elimina algo, guarda en PocketBase al instante.
1. **Por `id` exacto.**
2. **Misma acta regenerada:** `prestadorId + régimen + numero + meses del período` (antes sin período: dos actas de trimestres distintos con el mismo número —p. ej. tras una renumeración— se borraban entre sí).
   - **v2.33 — el régimen es obligatorio aquí.** El número de acta es igual en ambos regímenes (`contrato-1` = 1T…) y, antes de v2.23 (chips de radicación con el mismo registro para RS y RC) o mientras faltó el registro de un régimen, el acta S y la C del mismo trimestre quedaban con el **mismo `prestadorId`**: este paso borraba la de menor %. Reproducido en navegador (Armando Pabón: el acta S de marzo desaparecía; San Rafael: la C de marzo). Las que se perdieron así pueden estar en "Ver limpieza" del navegador que tenga el respaldo (salen "sin equivalente" → **Recuperar**).
3. **Mismo contrato + régimen + meses evaluados:** clave `normContrato(contrato) || prestadorId` + régimen + `mesesDePeriodo(periodoEvaluado)`. Entiende cualquier formato: "Marzo 2026" = "1T 2026"; "Abril 2026, Mayo 2026, Junio 2026" = "Abril, Mayo y Junio 2026" = "2T 2026".
   - Queda **la real antes que la histórica** (`esActaHistorica`: `_placeholder` o número `HIST-…`), y entre reales **la de mayor %**.
- **Ya no renumera** (antes el "paso 4" cerraba huecos y cambiaba números ya impresos, en contra del sufijo fijo por trimestre `-1`=1T, `-2`=2T…).
- **v2.28 — "Ver limpieza"** (botón del encabezado, admin, junto a Restaurar): compara el respaldo local `actas_backup*` (que nunca se sobrescribe con menos actas) con las actas actuales y lista cada acta quitada, si era histórica, y cuál se conservó (`clavePeriodoActa`). Las reales tienen **Recuperar**: se agregan con `_conservar: true` y `deduplicarActas` las excluye de los pasos 2 y 3.
- Caída 496 → 391 (10/11/2026) tras v2.27: corresponde a la limpieza de actas HIST repetidas (y reales del mismo período); el detalle exacto está en "Ver limpieza" del navegador que tenía el respaldo.
- `mesesDePeriodo(texto)` → `['2026-04','2026-05','2026-06']`: meses por nombre (cada mes toma el primer año escrito después), o códigos `1T…4T`, `O/S` según `RAD_TRIMS` (1T = solo marzo 2026; O/S = ene–feb 2027).

### Actas históricas `HIST-…` (api/seed-actas.js)
- Marcadores de períodos evaluados **fuera de la app** (hoja de seguimiento 2026): `servicios: []`, `_placeholder: true`. Sirven para que "Listos para evaluar" no muestre esos trimestres.
- El script se ejecutó **dos veces** (26/10/2026 20:41 y 20:47) con formatos de período distintos ("1T 2026" y "Marzo 2026"), y el contrato quedó ligado al registro Subsidiado aunque el acta fuera Contributivo → actas repetidas al 0% (ej. SUMINFARMA MDC-44001-2026-15: 9 actas → 4 tras v2.27).
- **v2.27:** el endpoint responde `410` (desactivado). En las listas se muestran como **"Histórico"** (sin %), con insignia **S/C** cuando su régimen difiere del contrato; en los cajones de Mantenimiento cada acta va al panel de **su** régimen.

### Reportes (`components/ReportesTab.tsx`) — v2.32
- **No incluyen las actas históricas HIST-…** (`esActaHistorica`, ahora exportada desde `utils/logic.ts`): no tienen servicios y contarían como 0%. El indicador "Total Actas" muestra "+ N históricas no incluidas".
- Al resto se le completan los campos que falten antes de calcular: `empresa` (o `prestadorNombre`, o nombre del registro), `fechaActa` (o `createdAt`, o `fechaCreacion`), `contrato`, `periodoEvaluado`, `numero`, `servicios`.
- Causa del bloqueo en blanco (19/11/2026): las HIST no traen `fechaActa` ni `empresa`; el orden del Consolidado hacía `b.fechaActa.localeCompare(...)` y React dejaba toda la app en blanco. Reproducido en navegador con 80 actas.
- `components/ErrorBoundary.tsx` envuelve Reportes: si algo falla al dibujar, muestra el error y "Reintentar" en esa sección en vez de dejar toda la app en blanco. El proyecto **no tiene `@types/react`**: en componentes de clase declarar `props`/`setState` (`declare props: Props`).

### Reporte unificado por prestador y por contrato (v2.35)
- **Consolidado** tiene 4 filtros: **Prestador (nombre o NIT)** —buscador que agrupa por NIT (`normNit`) todos los contratos y regímenes de la IPS; también encuentra por número de contrato—, **Contrato** (ambos regímenes juntos, por `firmaContrato`; si hay prestador, solo los suyos), **Período** y **Régimen**.
- **Período = trimestre** (`trimestreDeActa`, utils/logic): las opciones son "1T 2026 · Marzo", "2T 2026 · Abril, Mayo, Junio", "3T 2026 · Julio, Agosto, Septiembre", "4T 2026 · Octubre, Noviembre, Diciembre", "O/S 2026 · Enero, Febrero 2027"; los contratos 2025 usan trimestres de calendario y ene–feb 2026 = "O/S 2025". Agrupa todas las formas en que se digitó el período (`mesesDePeriodoFlexible`: "JUL,AGO,SEP", "Jul, Agos, Sept 2025", "JULIO, AGOSTO Y SEPTIEMBRE" sin año → año de la fecha del acta, o el anterior si los meses quedarían después de ella). El trimestre es el que tiene más meses del período ("Abril–Julio 2026" → 2T). Lo usan también Por Período y Especialidades. Probado con los 19 textos reales del desplegable.
- Al elegir prestador o contrato aparece el **reporte unificado**: encabezado (nombre, NIT, municipio, contratos, actas), Programado / Ejecutado / % cumplimiento total (Σ ejecutado ÷ Σ programado) / % promedio de actas; tabla **contrato × régimen × trimestre** (cada celda el % de esas actas; "(2)" si hay más de una; tooltip con las actas), "Total contrato (S + C)" y **TOTAL PRESTADOR/CONTRATO**; tabla **por servicio** con TOTAL; abajo, las actas incluidas (con NIT y trimestre).
- **Excel legible (v2.36, `utils/excelReporte.ts`)**: todas las descargas de Reportes llevan título, los filtros usados y la fecha, encabezados claros, anchos de columna calculados, miles (`#,##0`) y porcentajes (`0%`, guardados como fracción), autofiltro en la tabla principal, columna **Estado** con semáforo en texto (🟢 Cumple · 🟡 80–99% · 🟠 50–79% · 🔴 Menos de 50%) y notas "CÓMO LEER" al pie.
  - Consolidado → hojas **Resumen** (indicadores + "Cumplimiento por prestador y trimestre" con TOTAL; con prestador/contrato: "Cumplimiento por contrato, régimen y trimestre" con "Total contrato" y TOTAL, y "Cumplimiento por servicio"), **Actas** (una fila por acta, sin columnas por servicio) y **Servicios por acta** (una fila por servicio de cada acta). Antes era una sola hoja cruda con decenas de columnas "SERVICIO %".
  - Por Prestador y Por Período → hojas Actas y Servicios por acta; Ranking y Especialidades → una hoja con título y formatos.
  - Nombre de archivo `Reporte_<prestador o contrato>_<AAAA_MM_DD>.xlsx` (`nombreArchivoXls(base, sufijo)`: se acorta el nombre, no la fecha).
  - SheetJS community (xlsx 0.18.5) **no escribe negritas, colores ni paneles inmovilizados**; para eso haría falta otra librería (p. ej. `xlsx-js-style`), que no está instalada.
- **PDF** imprime el resumen y la lista.
- Por Prestador busca también por NIT.
- **% de cumplimiento = el del acta impresa** (`pctCumplimientoActa`/`totalesActa`/`ejecutadoServicio` en utils/logic): RIPS + renuencias + vinculados − duplicados excluidos, topado por servicio. Antes Reportes y las tarjetas (Dashboard, Prestadores, lista de Actas) usaban solo el conteo RIPS y algunas sin topar, así que una misma acta podía mostrar % distintos.
- `RAD_TRIMS`, `mesClave`, `mesesDePeriodo`, `normContrato`, `normNit` y `firmaContrato` pasaron de App.tsx a `utils/logic.ts` (compartidas); el script `scripts/regimenes/crear-regimen-desde-actas.mjs` las importa de ahí.

### Validación al generar acta (`handleGenerarActa`) — v2.15 → v2.33
Si ya existe un acta para el mismo `contrato + regimen + periodoEvaluado`, muestra alerta (v2.33: mismo contrato por `firmaContrato` —no otra acta del mismo NIT con otro contrato— y mismo período escrito igual **o** con los mismos meses, "Marzo 2026" = "1T 2026"; por NIT solo si el acta no tiene contrato). `handleSaveInlineActa` también exige el mismo régimen para proponer reemplazar un acta.
> ⚠️ Ya se cuenta con una evaluación para: Contrato / Prestador / Período / Acta (N%)
> ¿Desea reemplazar?

Si el usuario cancela, no se genera la nueva. Si confirma, se elimina la existente.

---

## Tipos de contrato (`tipoContrato` en `types.ts`)

| Tipo | Constante en `logic.ts` | Tema | Descripción |
|---|---|---|---|
| `ASISTENCIAL` | `TIPOS_ASISTENCIAL` | Azul índigo | 11 servicios: consulta, odonto, enfermería, lab, imagen, gineco, medicina interna, TAB, urgencias, hosp, medicamentos |
| `ESPECIALIDADES` | `TIPOS_ESPECIALIDADES` | Morado | 6 servicios especializados |
| `CAPITA AMPLIADA` | `TIPOS_CAPITA_AMPLIADA` | Verde esmeralda | ASISTENCIAL + pediatría, nutrición, psicología |
| `PAI` | `TIPOS_PAI` | Naranja | 14 biológicos mapeados a CUPS 993xxx |

---

## Sincronización multi-dispositivo (v2.3+)

| Momento | Qué hace |
|---|---|
| **Carga inicial** | Fusiona localStorage + PocketBase. La nube tiene prioridad en conflicto de ID. |
| **Auto-save** (useEffect) | Cada vez que cambia estado clave, guarda en PocketBase si `cloudInitialized.current === true`. |
| **Poll 60 s** | Descarga cloud, fusiona con local. Si hay registros solo-locales, los sube. |
| **Sincronizar** | Botón manual: pull → merge → push fusionado. |
| **Ping 2 min** | `supabaseStatus` — verifica disponibilidad de PocketBase cada 2 minutos. Indicador verde/rojo/amarillo en header. |

### Dedup de prestadores (corregido v2.30)
Clave secundaria: `clavePrestador(p)` = **NIT + contrato + régimen**, comparando el texto tal cual (v2.31: sin normalizar, para no fusionar solos duplicados escritos distinto que pueden tener metas distintas; "Validar prestadores" los señala). Se usa en la carga inicial (localStorage), la carga desde la nube, el poll de 60 s y "Sincronizar".
> **Auditoría con datos reales (12/11/2026, solo lectura):** 134 registros (70 S, 64 C), 402 actas (304 reales, 98 históricas). 218 actas mal ubicadas: 66 se mueven solas con v2.30; 152 esperan a que exista el registro de su régimen. 164 pares contrato+régimen sin registro: ~55 son el régimen borrado de un contrato que tiene el otro (volver a crearlos), ~109 contratos sin ningún registro (sobre todo PMS, DNT, PAI). 6 registros duplicados (todos Contributivo, escritos distinto). 0 pares S/C con metas idénticas.
> **Causa raíz (hasta v2.29):** la clave era `${nit}|${contrato}` sin régimen. Cuando Subsidiado y Contributivo tienen el mismo número de contrato (lo normal), cada carga/sincronización dejaba **solo uno** de los dos registros y lo guardaba en la nube. De ahí: "mismas metas en ambos regímenes", "no hay contrato Subsidiado registrado" y actas ligadas al registro del otro régimen. Los registros borrados hay que volver a crearlos (aparecen en "Validar prestadores" → "Radicados con datos, pero sin registro en la app" y en las filas "sin registro en la app" del panel Prestadores). Cualquier pestaña abierta con una versión anterior sigue borrando: recargar todas.

### Dedup de actas
Ver sección **Deduplicación de actas** arriba.

---

## Cada contrato con sus dos regímenes (v2.33)
Regla del usuario: **todo contrato debe tener un registro SUBSIDIADO y uno CONTRIBUTIVO**, cada uno con sus propias metas (nunca copiadas del otro régimen).

### Funciones (módulo, App.tsx)
- `firmaContrato(c)` (utils/logic.ts desde v2.35) = letras + números del contrato (`ASB|44035-2026-25`): `ASB-44035-2026-025` = `ASB 44035-2026-25`; prefijos distintos (ASB / ASE / EB / MDC) son contratos distintos.
- `revisarRegimenes(prestadores, actas)` agrupa los registros por `normNit + firma` y devuelve `faltantes` (contrato con un solo régimen), `soloActas` (actas reales de un contrato sin ningún registro), `escritosDistinto`, `duplicados` (mismo contrato y régimen dos veces), `sinContrato`, `porClave` y `claveDe(nit, contrato, régimen)`.
  - Una variante con un número de más al final se toma como el mismo contrato si el NIT tiene el número sin sufijo: `ASB-44378-2026-29-2` (número de acta digitado como contrato) = `ASB-44378-2026-29`; `44090-086-AS_4` = `44090-086-AS`. Salen en "escrito distinto" con **"Usar …"** (`unificarContrato`).
- `metasDesdeActas(actasDelRegimen, tipoBase, metasOtro)`: acta real más reciente (último mes del período) → `monthlyGoal = round(programado ÷ meses del período)`. Avisa si no divide exacto o si salen **iguales a las del otro régimen** (acta generada con las metas equivocadas, bug anterior a v2.23). PAI: metas en 0 (el acta guarda el total de biológicos). Tipo de contrato: el del registro existente, o el que contenga todos los servicios del acta.
- `repartirActasGrupo(grupo, actas)`: cada acta en el registro de **su** contrato y régimen (`porDestino`); las que no tienen registro de su régimen quedan en `huerfanas`. Lo usan el panel Prestadores del Dashboard y la pestaña Prestadores.

### Interfaz
- Pestaña **Mantenimiento → Prestadores**: botón **"Validar regímenes (N)"** y aviso ámbar "N contratos sin sus dos regímenes" → ventana **"Cada contrato con sus dos regímenes"**: escritos distinto (Usar …), registros repetidos (con fecha de creación, metas y actas, botón eliminar), tabla de faltantes con casilla, metas propuestas (de qué acta salen), radicación del régimen faltante (meses con datos, índice `radIndiceMeses`) y **"Crear {régimen}"**; **"Crear los N registros marcados"** crea todos de una vez (confirmación con cuántos llevan metas de actas y cuántos quedan en 0). Bloqueados hasta corregir: sin número de contrato o NIT mal digitado (`problemaFaltante`).
- En cada cajón de NIT: insignia **"⚠ falta S/C"**, cada acta en su registro (antes el registro C mostraba también las actas S por NIT + contrato), fila punteada **"falta este régimen"** con sus actas y **"Crear Subsidiado/Contributivo"**, insignia **"⚠ sin metas"** cuando todas las metas están en 0. Las tarjetas de acta ya no son un componente definido dentro del render (`ActaMiniCard` → `miniCard()`; con eso `tsc` queda en 0 errores).
- Panel Prestadores del Dashboard: mismas filas "falta este régimen" / "sin registro en la app" con **"+ Crear {régimen}"** y la insignia "falta S/C".
- `abrirCrearRegimen(f)` precarga el formulario (mismo contrato normalizado, NIT, datos del registro existente o del acta, tipo, metas propuestas) y muestra la nota `prestFormNota` arriba del formulario. El formulario va en `z-[80]` (encima de las ventanas de validación).
- La oferta "¿Agregar régimen …?" tras guardar ahora revisa **por contrato** (antes por NIT: un NIT con otro contrato en ese régimen la ocultaba) y usa las metas de las actas del régimen si las hay.
- "Validar prestadores" (radicación) enlaza a esta ventana.

### Datos reales (20/11/2026, solo lectura)
146 registros (77 S, 69 C; sin bajas desde el 12/11 → ya no se borran registros), 421 actas (323 reales, 98 históricas). 117 contratos (NIT + contrato): **22 con los dos regímenes, 95 con uno** (40 sin Subsidiado, 55 sin Contributivo); 45 tienen actas del régimen faltante con metas recuperables; 42 tienen radicaciones con datos en el régimen faltante. Varios registros sin contrato, dos con el contrato escrito en el NIT y uno de prueba ("perpetuo"). **PocketBase no tiene respaldos** (`/api/backups` vacío): conviene activarlos en el panel de PocketBase.
- ASB-44035-2026-25 (San Rafael de Albania): el Subsidiado se borró con el bug anterior a v2.30 y el usuario lo volvió a crear el 20/11 08:19; sus actas S (1T, 2T) quedaron en él. RS y RC tienen radicado jul–sep: el 3T está listo en ambos regímenes.

### Creación de los Subsidiado faltantes desde sus actas (20/11/2026, pedido del usuario)
Script `scripts/regimenes/crear-regimen-desde-actas.mjs` (usa las funciones de App.tsx extraídas con esbuild; credenciales leídas en memoria de `services/supabaseClient.ts`; en la nube `NODE_USE_ENV_PROXY=1`, entorno `evaluacion-rips-2026`):
- `--plan`: solo lectura. Por cada contrato con registro del otro régimen y sin el pedido, decide: `crear`, `menor_que_contributivo_en_algun_servicio`, `iguales_al_otro_regimen`, `division_inexacta_revisar`, `sin_actas_del_regimen`, `pai_digitar_metas`, `nit_mal_digitado`, `sin_numero_de_contrato`. Calcula los dos regímenes.
- `--aplicar --regimen=SUBSIDIADO --claves-archivo=<plan>.json`: vuelve a leer, guarda respaldo `prestadores_respaldo_<fecha>` en app_storage, reintenta si `prestadores` cambió mientras escribía, agrega los registros (`metasRecuperadasDe`, `creadoDesdeActas`) y verifica. No toca `actas` (la app las reasigna sola con `reasignarActasPorRegimen` al abrirse).
- Regla: metas = acta real más reciente del régimen que divide exacto (programado ÷ meses); se crea SUBSIDIADO solo si **ningún servicio queda menor** que en el Contributivo y al menos uno es mayor (para CONTRIBUTIVO, al revés).
- **Resultado:** 23 SUBSIDIADO creados y verificados (146 → 169 registros; siguen a los 4 min). Respaldo: `prestadores_respaldo_2026-11-20-14-17-16` (146). 10 de los 23 son contratos del ciclo anterior (formato `NNNNN-NNN-AS` / `-EB`, actas oct 2025–feb 2026).
- Quedaron para revisar a mano: ALE SALUD ASE-44430-2026-60 (nutrición y psicología menores), DUSAKAWI IPS ASB-20045-2026-26 y ASB-20621-2026-17 (pediatría, psicología, nutrición menores); 2 con NIT mal digitado; 10 sin actas Subsidiado (metas a digitar).
- Falta CONTRIBUTIVO (no se aplicó): 11 cumplen la regla (C menor que S), 2 con metas iguales al Subsidiado (acta C generada con las metas S: ANESHI WAYAA ASB-44078-2026-32, SANTA TERESA ASB-44090-2026-10), 1 con un servicio mayor que el S (WALEKERU 44001-133-AS), 1 PAI, 31 sin actas C.
- Resultados detallados (sin valores de metas) en la rama `claude/crear-subsidiados`, carpeta `diagnostico/`.

## Lista de Prestadores — Cajones colapsables (v2.11+)
*Pestaña Prestadores (gestión completa)*

- Los prestadores están agrupados por NIT
- **Por defecto colapsados** — header muestra nombre, NIT, ubicación, badges S:/C: y total de actas
- **Clic en el header** → abre el cajón con:
  - Panel **SUBSIDIADO** (izquierda): mini tarjetas de actas verde/amarillo/rojo con % cumplimiento
  - Panel **CONTRIBUTIVO** (derecha): ídem
  - Clic en mini tarjeta → abre el acta
  - Contratos completos con botones (Cargar Metas, Acta, editar, eliminar)
- `expandedNits: Set<string>` — controla qué grupos están abiertos

---

## Dashboard — Panel Prestadores (v2.14+)
*Panel lateral derecho del Dashboard*

- Agrupa los contratos por NIT/IPS: una IPS con contratos subsidiado y contributivo aparece como una sola fila.
- **Clic en el header** despliega cajón con cada contrato coloreado (verde = SUBSIDIADO, naranja = CONTRIBUTIVO) y sus actas con barra de progreso y %.
- Botón **+ Acta** por contrato; botón **Ver** por acta navega al editor inline.
- Badges **S** y **C** en el header indican regímenes disponibles.
- Estado: `dashExpandedNits: Set<string>` — controla qué grupos están abiertos.
- Grupos precalculados ANTES del `return (<>` en el IIFE del tab dashboard (patrón crítico — no definir dentro del JSX).
- **v2.30 — cada acta en el contrato de SU régimen:** el grupo reparte sus actas por contrato normalizado + régimen del acta (`porDestino`). Si no existe el registro de ese régimen, las actas salen en una fila punteada **"contrato · RÉGIMEN · sin registro en la app"** con **"+ Crear contrato"** (abre el formulario con NIT, contrato y régimen precargados y metas en 0).
- `reasignarActasPorRegimen(actas, prestadores)` (módulo, efecto en App): si el `prestadorId` de un acta apunta a un registro de otro régimen (o a uno borrado) y existe un único registro con el mismo contrato y el régimen del acta, cambia `prestadorId` y guarda el anterior en `prestadorIdAnterior`. Es idempotente; al crear el registro faltante, sus actas pasan solas.

---

## Renuencias (búsquedas fallidas) — v2.12+

- La sección "Renuencias y Búsquedas Fallidas" usa `chartData` como fuente de verdad: cualquier servicio que aparece en la gráfica aparece también en renuencias.
- Bug anterior (v2.11 y antes): filtraba por tipo de contrato del prestador y omitía PEDIATRÍA, PSICOLOGÍA, NUTRICIÓN cuando el tipo caía a `ASISTENCIAL`.
- El total de cada servicio suma `RIPS + renuencias ingresadas`.

---

## Renuncias — Trazabilidad completa (v2.13+)

- El campo **Responsable** es un `<select>` alimentado desde la lista de funcionarios registrados (antes era texto libre).
- Al abrir el formulario "Nueva Renuncia" se auto-rellena:
  - **Funcionario**: `currentUser.nombre` (usuario logueado)
  - **Prestador / Contrato / Régimen**: prestador detectado en RIPS (si existe)
  - **Período**: mes y año actual
- El campo Responsable es obligatorio — no se guarda sin identificar quién la registró.
- En PocketBase (`renuncias` key) queda trazabilidad: prestador, tipo de servicio, funcionario responsable.

---

## Formulario de Prestadores

### Nuevo prestador / + Contrato / Reset tras guardar
Siempre inicia con `tipoContrato: 'ASISTENCIAL'` y `TIPOS_ASISTENCIAL` en cero.

### Editar prestador existente
El formulario se popula desde `p.metas` del prestador seleccionado.

### Validación del N° de contrato (v2.26)
Objetivo: que el mismo contrato quede escrito **idéntico** en ambos regímenes y igual que en radicación, para que cada régimen tome sus propias metas.
- Al guardar, `handleSavePrestador` normaliza con `limpiarContrato` (mayúsculas, guiones unicode → `-`, espacios → `-`, sin guiones repetidos) y limpia el NIT (sin espacios ni puntos).
- `validarContratoPrestador(form, editId)` devuelve avisos:
  - **error** (bloquea, `alert`): contrato vacío; ya existe el mismo contrato normalizado en el **mismo régimen** (otro registro).
  - **aviso** (pide confirmación al guardar): formato distinto a `XXX-#####-AAAA-##`; otro registro del mismo NIT con número parecido (`simContrato >= 2`) pero escrito distinto; contrato que no existe en radicación para ese NIT (sugiere los radicados).
  - **info**: el NIT no aparece en radicación.
- En el formulario, debajo del campo N° de Contrato: "Se guardará como …", los avisos y botones **"Usar …"** que reemplazan el número por el sugerido; "✓ Coincide con radicación" cuando todo cuadra.
- Los datos de radicación se cargan también al abrir el formulario (admin) para poder comparar.
- "Sí, crear {régimen complementario}" precarga **el mismo número de contrato** (antes quedaba vacío y se redigitaba).
- Probado con 7 casos (espacios, cero faltante, guiones unicode, duplicado, edición del mismo registro, prefijo distinto, NIT ausente, vacío).

### Selector de prestador (Carga de Datos)
- Al seleccionar un prestador diferente al activo → RIPS se limpian automáticamente
- Detección desde archivos solo corre si `!detectedPrestadorId` (no sobreescribe selección manual)

---

## Modo Auditoría (v2.8+)

- `isAuditMode = !detectedPrestadorId && registros.length > 0`
- La gráfica muestra todos los tipos de servicio encontrados ordenados por cantidad, sin filtrar por metas
- Útil para explorar archivos desconocidos sin necesitar un prestador registrado

---

## Reglas críticas de React (lecciones de crashes anteriores)

1. **Nunca definir componentes React dentro de otra función de render.** React los trata como tipos nuevos en cada render → desmonta y remonta → estado perdido → crash.
2. **Todo estado referenciado en JSX debe estar definido.** Un revert que elimina estado pero deja el JSX que lo usa genera `Cannot read properties of undefined` al cargar.
3. **Todos los iconos lucide-react usados en JSX deben estar importados.** Un `<ChevronDown />` sin importar lanza `ReferenceError` en runtime que deja la página en blanco sin mensaje de error visible. Verificar siempre la línea de imports al agregar iconos nuevos.
4. **Precomputar grupos/datos ANTES del `return (<>` en IIFEs de tabs.** Calcular dentro del JSX (especialmente con `Map` o funciones complejas) puede causar errores de parsing del TSX o crashes silenciosos.
5. **No usar `Map<K,V>` como tipo anotado dentro de TSX.** Usar `Record<string, T>` o anotar fuera del JSX. El parser de TSX puede confundir los genéricos con tags JSX.

---

## Versiones

| Versión | Tag git | Descripción |
|---|---|---|
| **2.36** | `v2.36` | Excel de Reportes fácil de leer: hoja Resumen con título, filtros, indicadores y tablas con totales; hojas Actas y Servicios por acta (una fila por servicio, sin decenas de columnas); porcentajes y miles con formato, autofiltro y semáforo de estado. |
| **2.35** | `v2.35` | Reportes: reporte unificado por prestador (todos sus contratos y regímenes) y por contrato, con búsqueda por nombre, NIT o contrato; período como trimestre (1T Marzo, 2T Abril–Junio, 3T Julio–Septiembre…) aunque se haya escrito distinto; Excel con hojas por contrato/trimestre y por servicio. El % de cumplimiento de reportes y tarjetas es el mismo del acta impresa. |
| **2.34** | `v2.34` | Impresión del acta con márgenes de 10 mm propios en cada hoja: sale igual en Windows o Mac, Chrome, Edge o Brave, en Carta o A4, aunque el navegador tenga "Márgenes: Ninguno"; el acta se ajusta al ancho del papel. |
| **2.33** | `v2.33` | Cada contrato con sus dos regímenes: "Validar regímenes" lista los que tienen uno solo y crea el que falta (uno a uno o todos), con metas recuperadas de sus propias actas; unificar contratos escritos distinto y ver repetidos. Cada acta en el registro de su régimen. Fix: la limpieza de actas borraba el acta S o C del mismo trimestre cuando ambas estaban ligadas al mismo registro. |
| **2.32** | `v2.32` | Reportes ya no se quedan en blanco: excluyen las actas históricas (sin servicios ni fecha), completan campos faltantes y quedan protegidos con un ErrorBoundary. |
| **2.31** | `v2.31` | La fusión de prestadores compara NIT + contrato + régimen tal cual (sin normalizar) para no unir solos duplicados escritos distinto. Auditoría real de regímenes documentada. |
| **2.30** | `v2.30` | Causa raíz: la fusión de prestadores usaba NIT + contrato sin régimen y borraba uno de los dos regímenes del mismo contrato; ahora incluye el régimen. Actas pasadas al contrato de su régimen (automático) y fila "sin registro en la app" con "+ Crear contrato". |
| **2.29** | `v2.29` | "Validar prestadores": cada registro de la app frente a radicación mes a mes (meses de atención), con contratos faltantes, mal escritos o sin radicaciones. Confirmado con datos reales que `periodo_mes` es mes de factura (atención + 1). |
| **2.28** | `v2.28` | "Ver limpieza" lista las actas quitadas por la limpieza (desde el respaldo local) con opción Recuperar; meses de atención desde fecha_min/fecha_max de radicación cuando existen; secretos fuera de CLAUDE.md y sección de seguridad. |
| **2.27** | `v2.27` | Actas HIST repetidas: dedup por meses del período (real antes que histórica) y sin renumeración; seed-actas desactivado; "Histórico" en listas. Pendientes con una sola regla en panel, Estado Global, alerta y check-pending; acta por contrato (no por NIT); diagnóstico en el buscador con facturas radicadas; radicación se recarga cada 15 min. |
| **2.26** | `v2.26` | Validación del N° de contrato al crear/editar prestadores: normalización, bloqueo de duplicados por régimen, avisos y sugerencias "Usar …" contra el otro régimen y radicación; el régimen complementario precarga el mismo contrato. |
| **2.25** | `v2.25` | Metas del régimen correcto aunque el número de contrato del registro no coincida con radicación (contrato normalizado → NIT + régimen → otro régimen con aviso); selector para elegir el registro en el preview. |
| **2.24** | `v2.24` | El régimen complementario ya no copia las metas (inicia en cero); el preview indica el registro de origen de las metas y avisa si ambos regímenes tienen metas idénticas. |
| **2.23** | `v2.23` | Listos para evaluar: el prestador y sus metas se eligen por contrato + régimen (antes ambos regímenes usaban las mismas metas); aviso si falta el contrato del régimen. |
| **2.22** | `v2.22` | Guardar el acta no cierra la ventana: queda "✓ Guardada" y sugiere imprimir; cerrar pide confirmación si no se ha guardado o impreso. |
| **2.21** | `v2.21` | Duplicados con el mismo formato que vinculados de Urgencias en todos los servicios: "+N duplicados" y "Sumar (k/N)", selección por grupo, guardada en el acta y reversible (no borra registros). PAI agrupa vacunas. |
| **2.20** | `v2.20` | Duplicados revisables y quitables por servicio desde el acta (selección por grupo); renuencias del acta salen de los registros de la pestaña Renuencias, no de los números manuales del Dashboard. |
| **2.19** | `v2.19` | Líneas vinculadas a urgencias: selección individual por línea o todas; la selección se guarda en el acta. |
| **2.18** | `v2.18` | RIPS se cargan sin filtrar; duplicados (incl. urgencias/hosp) se revisan y quitan desde el acta; columna Renuencias editable; líneas de Otros Servicios vinculadas a urgencias con opción "Sumar"; fix fecha de ingreso en urgencias. |
| **2.17** | `v2.17` | Dedup inteligente con aviso de duplicados; modal de revisión para actas automáticas y manuales; fix toggle inUrgenciasSection; badge pendientes filtra solo contratos registrados. |
| **2.16** | `v2.16` | Módulo radicación: panel "Listos para evaluar" integrado en Dashboard. Solo muestra contratos registrados en la app. Fix régimen, scale y prestador forzados desde radicación. Reintento 5xx. Preview de metas y renuencias al clic. |
| **2.15** | `v2.15` | Deduplicación de actas por contrato+régimen+período. Alerta detallada al crear acta duplicada. |
| **2.14** | `v2.14` | Dashboard Prestadores agrupados por IPS/NIT con cajón de contratos y actas. |
| **2.13** | `v2.13` | Renuncias: Responsable desde lista de funcionarios, auto-relleno al abrir formulario. |
| **2.12** | `v2.12` | Renuencias usa chartData como fuente de verdad; total incluye renuencias + RIPS. |
| **2.11** | `v2.11` | Cajones colapsables en lista de prestadores con mini vista SUBSIDIADO/CONTRIBUTIVO. |
| **2.10** | `v2.10` | Migración de Supabase a PocketBase en VPS Contabo propio. |
| **2.9** | `v2.9` | Monitor de estado PocketBase con indicador verde/rojo en header, ping cada 2 min. |
| **2.8** | `v2.8` | Modo Auditoría: sin prestador seleccionado muestra todos los tipos de servicio. |
| **2.7** | `v2.7` | Selector de prestador limpia RIPS al cambiar. Detección no sobreescribe selección manual. |
| **2.6** | `v2.6` | RIPS se limpian al detectar prestador diferente en upload. |
| **2.5** | `v2.5` | Fix "Guardar Sesión": pull→merge→push (antes destruía datos de otros PCs). |
| **2.4** | `v2.4` | Fix "+Contrato" heredaba metas del prestador activo. |
| **2.3** | `v2.3` | Sync bidireccional de prestadores. Fix acta PAI. Fix poll pierde actas locales. |
| **2.2** | `v2.2` | Vista Previa dinámica desde RIPS. Migración auto actas PAI. Limpiar RIPS para todos. |
| **2.1** | `v2.1` | CAPITA AMPLIADA y PAI. Dashboard PAI unificado. Renuencias filtradas por tipo. |
| **2.0** | `v2.0` | Primera versión estable. MEDICAMENTOS corregido, impresión limpia, logo restaurado. |

```bash
# Volver a una versión
git checkout v2.15

# Crear tag nuevo
git tag v2.15 && git -c http.proxy="" -c https.proxy="" push \
  "https://<TOKEN>@github.com/chuvanegas/evaluacion-rips-2026.git" v2.15
```

---

## Rutas que abren el formulario de prestador

| Botón | Ubicación | Estado |
|---|---|---|
| "Nuevo Prestador" | Cabecera de la lista | ASISTENCIAL en 0 |
| Reset tras guardar | `handleSavePrestador` (~línea 770) | ASISTENCIAL en 0 |
| "+ Contrato" | Header del grupo NIT | ASISTENCIAL en 0 (corregido v2.4); contrato vacío con sugerencias "Usar …" (v2.26) |
| "Sí, crear {régimen}" | Oferta tras guardar un prestador | Metas de las actas de ese régimen o en 0 (v2.33), mismo N° de contrato precargado (v2.26) |
| "Crear {régimen}" / "+ Crear …" | Ventana "Cada contrato con sus dos regímenes", filas "falta este régimen" (Prestadores y Dashboard) | `abrirCrearRegimen`: metas desde sus actas o en 0, nota arriba del formulario (v2.33) |
| **Editar (lápiz)** | Fila de contrato | Carga datos existentes — correcto |
