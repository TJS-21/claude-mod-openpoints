import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Liste, Punkt } from '../types'

const PANE = 'openpoints'
const TITLE = 'Offene Punkte'
const TOOL_SETZEN = 'mcp__openpoints__punkte_setzen'
const TOOL_HINZU = 'mcp__openpoints__punkte_hinzufuegen'
const TOOL_ERLEDIGT = 'mcp__openpoints__punkte_erledigt'
const TOOL_KLAEREN = 'mcp__openpoints__punkte_klaeren'
// Voreinstellungen = Timos Werte; wer die Mod sonst nutzt, trägt beim Installieren eigene ein (userConfig in plugin.json).
const STANDARD = {
  datenRepo: 'https://github.com/TJS-21/claude-openpoints-daten',
  name: 'Timo Schroeder',
  email: '223644582+TJS-21@users.noreply.github.com',
}
let DATEN = STANDARD.datenRepo
let AUTOR = ['-c', `user.name=${STANDARD.name}`, '-c', `user.email=${STANDARD.email}`]
let VORNAME = 'Timo'
let REGELN = regeln(VORNAME)
// Ordner der laufenden Sitzung: neue Punkte gehören ins Projekt dieses Ordners
let ORDNER = ''

// Aus einem Ordnernamen den slug der Liste: „MAT_Speakerseite“ → „mat-speakerseite“
function ordnerSlug(name: string): string {
  const umlaute: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss' }
  return name.toLowerCase().replace(/[äöüß]/g, c => umlaute[c] ?? c).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
}

// Zusatz zur Regel, sobald der Ordner der Sitzung bekannt ist; nur schlichte Namen kommen in den Systemprompt
function ordnerRegel(): string {
  const slug = ordnerSlug(ORDNER)
  if (slug === '' || !/^[\p{L}\p{N} ._-]{1,60}$/u.test(ORDNER)) return ''
  return `\nDiese Sitzung läuft im Ordner „${ORDNER}“. Punkte aus dieser Sitzung gehören ins Projekt „${ORDNER}“ (slug \`${slug}\`), auch wenn es die Liste noch nicht gibt. Nur was erkennbar nichts mit diesem Ordner zu tun hat, kommt in ein anderes passendes Projekt oder nach „Allgemein“.`
}
const SLUG = /^[a-z0-9][a-z0-9-]*$/
// Zeichen zum Auf- und Zuklappen: zugeklappt ein mittelgroßes Dreieck nach unten (wie bei einem Drop-down), aufgeklappt ein Minus
const PFEIL_ZU = '⏷'
const PFEIL_AUF = '−'
// So viele Projekte nennt das Band einzeln
const BAND_MAX = 3
// Dünne Trennlinie zwischen zwei Punkten: 1 Pixel hoch, dehnt sich auf die Breite der Seitenleiste
const LINIE = '<svg xmlns="http://www.w3.org/2000/svg" width="2000" height="1" viewBox="0 0 2000 1" preserveAspectRatio="none"><rect width="2000" height="1" fill="#3A3A3C"/></svg>'
// Kennung eines Punkts: wie ein slug, damit sie gefahrlos in Link-Adressen und Tasten-Schlüsseln stehen kann
const ID = /^[a-z0-9][a-z0-9-]{0,79}$/
// Für Link-Adressen: alles außer Buchstaben, Ziffern, - und _ ersetzen (auch für alte oder von Hand geänderte Listen)
// Repo-Adresse als Basis der Link-Adressen: nur schlichte https-Adressen
const LINK_BASIS = /^https:\/\/[A-Za-z0-9._~\/-]+$/
const anker = (key: string) => key.replace(/[^A-Za-z0-9_-]/g, '_')
// Kennung einer Sitzung der Desktop-App (für den Link „Zur Sitzung“)
const APP_SITZUNG = /^local_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const CHAT = /^https:\/\/claude\.ai\/chat\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/

// Aufräumregeln
const MAX_NEU = 5
const ERLEDIGT_TAGE = 14
const ALT_TAGE = 30

const listen = atom({ plugin: 'openpoints', key: 'listen' } as const, [])
const meldung = atom({ plugin: 'openpoints', key: 'meldung' } as const, '')
// Ob die Seitenleiste gerade offen ist: das Band zeigt dann „Einklappen“ statt „Öffnen“
const offen = atom({ plugin: 'openpoints', key: 'offen' } as const, false)
// Aufgeklappte Bereiche unten in der Seitenleiste („veraltet“, „erledigt“); zu sind sie von Anfang an
const auf = atom({ plugin: 'openpoints', key: 'auf' } as const, [])
// Uhrzeit des letzten Abgleichs mit GitHub, z. B. „22:41“
const stand = atom({ plugin: 'openpoints', key: 'stand' } as const, '')

// Seitenleiste öffnen bzw. schließen und den Zustand fürs Band merken
async function leisteAuf($: EngineInterface) {
  const r = await $.ui.open({ id: PANE, title: TITLE })
  await update($, offen, () => r.isPlaced)
  return r
}
async function leisteZu($: EngineInterface) {
  await $.ui.close({ id: PANE })
  await update($, offen, () => false)
}

type Eingabe = { slug: string; projekt: string; punkte: Array<{ id: string; text: string; kontext?: string; isDone?: boolean; chat?: string }> }
type Neu = { slug: string; projekt: string; text: string; kontext?: string; chat?: string }
type Verweis = { slug: string; id: string }

// Feste Regel im Systemprompt. Bewusst ohne die Listen selbst, damit der Prompt-Cache stabil bleibt.
// Punkte entstehen nur im Chat: Claude schlägt vor, die Person entscheidet dort mit vollem Zusammenhang.
function regeln(vorname: string): string {
  return [
    `Offene Punkte (Mod openpoints): ${vorname} führt projektübergreifend eine Liste offener Punkte.`,
    `Nennt deine Antwort Aufgaben oder Entscheidungen, die ${vorname} selbst erledigen muss und die nicht in dieser Antwort erledigt werden, oder wird etwas vertagt („später“, „vertagen wir“, „machen wir morgen“), dann frag am Ende kurz, ob du sie auf die Liste setzen sollst, mit Wortlaut und Projekt.`,
    `Trag erst nach dem OK von ${vorname} mit \`punkte_hinzufuegen\` ein. Nur eigene To-dos und offene Entscheidungen von ${vorname}, keine Alternativen zur Auswahl, nichts, was du gleich selbst erledigst, keine Rückfragen, die gerade beantwortet werden. Teilschritte zu einem Punkt zusammenfassen, auf Deutsch. Jeder Punkt hat einen kurzen Titel (\`text\`, höchstens etwa 6 Wörter) und einen \`kontext\` in 1–3 Sätzen: worum es geht, was der nächste Schritt ist und woher der Punkt kommt (Projekt, Anlass), so dass ${vorname} auch nach Tagen ohne den Chat weiß, wo es weitergeht.`,
    'Projekt: ein vorhandenes Projekt, wenn es passt (das Ergebnis jedes Aufrufs nennt sie), sonst slug `allgemein`, Projekt „Allgemein“.',
    'Wird ein Punkt der Liste im Gespräch erledigt, hak ihn mit `punkte_erledigt` ab und erwähne das in einem Halbsatz.',
    `Punkte mit dem Feld \`veraltet\` hat ${vorname} als nicht mehr passend markiert. Kommt das Thema im Gespräch dran, kläre mit ${vorname}, ob der Punkt gestrichen, angepasst oder wieder offen sein soll, und trag das Ergebnis mit \`punkte_klaeren\` ein; nicht eigenmächtig.`,
  ].join('\n')
}

// Übernimmt die Einstellungen; leere Felder fallen auf die Voreinstellung zurück.
function einstellen(options: Readonly<Record<string, unknown>>) {
  const text = (k: string, standard: string) => (typeof options[k] === 'string' && (options[k] as string).trim() !== '' ? (options[k] as string).trim() : standard)
  DATEN = text('daten_repo', STANDARD.datenRepo)
  // Die Voreinstellungen für Name und E-Mail gelten nur zusammen mit dem voreingestellten Repo.
  // Wer ein eigenes Repo einträgt und ein Feld leer lässt, schreibt mit der eigenen Git-Identität des Rechners.
  const eigenes = DATEN !== STANDARD.datenRepo
  const name = text('name', eigenes ? '' : STANDARD.name)
  const email = text('email', eigenes ? '' : STANDARD.email)
  AUTOR = [...(name !== '' ? ['-c', `user.name=${name}`] : []), ...(email !== '' ? ['-c', `user.email=${email}`] : [])]
  VORNAME = name === '' ? 'die Person' : (name.split(/\s+/)[0] ?? name)
  REGELN = regeln(VORNAME)
}

// Ordner der lokalen Kopie: bei Timos Repo wie bisher, bei jedem anderen ein eigener, damit nichts vermischt wird.
function ordnerName(): string {
  if (DATEN === STANDARD.datenRepo) return 'openpoints-daten'
  const teil = DATEN.replace(/\.git$/, '').split(/[/:]/).slice(-2).join('-').toLowerCase().replace(/[^a-z0-9-]+/g, '-')
  return `openpoints-daten-${teil}`
}

// Git-Vorgänge laufen nacheinander, auch wenn mehrere Knöpfe schnell hintereinander gedrückt werden.
let kette: Promise<unknown> = Promise.resolve()
function nacheinander<T>(f: () => Promise<T>): Promise<T> {
  const p = kette.then(f, f)
  kette = p.catch(() => undefined)
  return p
}

function uhrzeit(ms: number): string {
  try {
    return new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' }).format(new Date(ms))
  } catch {
    return ''
  }
}

async function heute($: EngineInterface): Promise<string> {
  return new Date(await $.clock.now()).toISOString().slice(0, 10)
}

function tageSeit(datum: string | undefined, tag: string): number {
  if (datum === undefined) return 0
  return Math.floor((Date.parse(tag) - Date.parse(datum)) / 86400000)
}

function norm(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9äöüß]+/g, ' ').trim()
}

function neueId(text: string, vergeben: Set<string>): string {
  const umlaute: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss' }
  const basis = norm(text).replace(/[äöüß]/g, c => umlaute[c] ?? c).split(' ').slice(0, 4).join('-') || 'punkt'
  let id = basis
  for (let n = 2; vergeben.has(id); n++) id = `${basis}-${n}`
  return id
}

async function ordner($: EngineInterface): Promise<string> {
  const { stdout } = await $.process.run(['sh', '-c', 'printf %s "$HOME"'])
  return `${stdout}/.claude/${ordnerName()}`
}

async function git($: EngineInterface, dir: string, args: string[]) {
  return $.process.run(['git', '-C', dir, ...AUTOR, ...args], { timeoutMs: 60000 })
}

// Holt den Stand von GitHub; bei einem Konflikt wird der Rebase abgebrochen, damit das Repo nicht hängen bleibt.
async function abgleichen($: EngineInterface, dir: string): Promise<string> {
  if (!(await $.fs.exists(`${dir}/.git`))) {
    const r = await $.process.run(['git', 'clone', '-q', '--', DATEN, dir], { timeoutMs: 120000 })
    return r.exitCode === 0 ? '' : 'Daten-Repo nicht erreichbar. Ist Git bei GitHub angemeldet?'
  }
  const r = await git($, dir, ['pull', '--rebase', '--autostash', '-q'])
  if (r.exitCode === 0) return ''
  await git($, dir, ['rebase', '--abort'])
  return 'Abgleich mit GitHub fehlgeschlagen, zeige letzten Stand.'
}

async function liesListe($: EngineInterface, dir: string, datei: string): Promise<Liste | undefined> {
  try {
    const raw = JSON.parse(String(await $.fs.read(`${dir}/punkte/${datei}`))) as { projekt?: string; punkte?: Punkt[] }
    return { slug: datei.replace(/\.json$/, ''), projekt: raw.projekt ?? datei, punkte: raw.punkte ?? [] }
  } catch {
    return undefined
  }
}

async function einlesen($: EngineInterface, dir: string) {
  const eintraege = (await $.fs.exists(`${dir}/punkte`)) ? await $.fs.list(`${dir}/punkte`) : []
  const neu: Liste[] = []
  for (const f of eintraege) {
    if (!f.name.endsWith('.json')) continue
    const l = await liesListe($, dir, f.name)
    if (l) neu.push(l)
  }
  neu.sort((a, b) => a.projekt.localeCompare(b.projekt, 'de'))
  await update($, listen, () => neu)
}

function laden($: EngineInterface) {
  return nacheinander(async () => {
    const dir = await ordner($)
    const hinweis = await abgleichen($, dir)
    await update($, meldung, () => hinweis)
    await einlesen($, dir)
    const jetzt = await $.clock.now()
    await update($, stand, () => uhrzeit(jetzt))
  }).catch(() => update($, meldung, () => 'Laden fehlgeschlagen.'))
}

// Gleicht ab, liest die Liste frisch von der Platte, ändert sie und lädt nur diese eine Datei hoch.
function aendern(
  $: EngineInterface,
  slug: string,
  f: (alt: Liste | undefined, tag: string) => Liste | undefined,
  nachricht: string,
) {
  return nacheinander(async () => {
    const dir = await ordner($)
    const hinweis = await abgleichen($, dir)
    if (hinweis !== '') {
      await update($, meldung, () => hinweis)
      return hinweis
    }
    const tag = await heute($)
    const geaendert = f(await liesListe($, dir, `${slug}.json`), tag)
    if (!geaendert) return 'Nichts geändert.'
    const punkte = geaendert.punkte.map(p => (p.erstellt === undefined ? { ...p, erstellt: tag } : p))
    const datei = `punkte/${slug}.json`
    // Ein frisches Daten-Repo hat noch keinen Ordner punkte/.
    await $.process.run(['mkdir', '-p', `${dir}/punkte`])
    await $.fs.write(`${dir}/${datei}`, JSON.stringify({ projekt: geaendert.projekt, punkte }, null, 2) + '\n')
    await git($, dir, ['add', '--', datei])
    // Unveränderte Liste: nichts zu committen, das ist kein Fehler.
    if ((await git($, dir, ['diff', '--cached', '--quiet', '--', datei])).exitCode === 0) {
      await update($, meldung, () => '')
      await einlesen($, dir)
      return ''
    }
    const c = await git($, dir, ['commit', '-q', '-m', nachricht, '--', datei])
    let p = c.exitCode === 0 ? await git($, dir, ['push', '-q']) : c
    if (c.exitCode === 0 && p.exitCode !== 0 && (await abgleichen($, dir)) === '') p = await git($, dir, ['push', '-q'])
    const ergebnis = c.exitCode !== 0 ? 'Gespeichert, aber nicht committet.' : p.exitCode !== 0 ? 'Gespeichert, aber nicht hochgeladen.' : ''
    await update($, meldung, () => ergebnis)
    await einlesen($, dir)
    return ergebnis
  })
}

// Ändert einen Punkt und vermerkt das Datum der Änderung.
function punktAendern($: EngineInterface, slug: string, id: string, f: (p: Punkt, tag: string) => Punkt, nachricht: string) {
  return aendern(
    $,
    slug,
    (alt, tag) => {
      if (!alt?.punkte.some(p => p.id === id)) return undefined
      return { ...alt, punkte: alt.punkte.map(p => (p.id === id ? { ...f(p, tag), geaendert: tag } : p)) }
    },
    nachricht,
  )
}

function setzeStatus($: EngineInterface, slug: string, id: string, isDone: boolean, text: string, projekt: string) {
  return punktAendern(
    $,
    slug,
    id,
    (p, tag) => {
      if (isDone) return { ...p, isDone: true, erledigtAm: tag }
      const { erledigtAm: _e, ...rest } = p
      return { ...rest, isDone: false }
    },
    `${projekt}: ${isDone ? 'erledigt' : 'wieder offen'} – ${text}`,
  )
}

function veraltetSetzen($: EngineInterface, slug: string, id: string, an: boolean, text: string, projekt: string) {
  return punktAendern(
    $,
    slug,
    id,
    (p, tag) => {
      if (an) return { ...p, veraltet: tag }
      const { veraltet: _v, ...rest } = p
      return rest
    },
    `${projekt}: ${an ? 'als veraltet markiert' : 'wieder offen'} – ${text}`,
  )
}

// Rückmeldung in der Leiste: sofort „läuft“, nach dem Speichern „fertig“; Fehler meldet aendern selbst.
async function mitMeldung($: EngineInterface, laeuft: string, fertig: string, f: () => Promise<string>) {
  await update($, meldung, () => laeuft)
  const r = await f()
  if (r === '') await update($, meldung, () => fertig)
}

function weg($: EngineInterface, slug: string, id: string, text: string, projekt: string) {
  return aendern(
    $,
    slug,
    alt => (alt?.punkte.some(p => p.id === id) ? { ...alt, punkte: alt.punkte.filter(p => p.id !== id) } : undefined),
    `${projekt}: entfernt – ${text}`,
  )
}

// Trägt neue Punkte ein, ohne Doppelte (auch sinngemäß gleicher Wortlaut) und höchstens MAX_NEU auf einmal.
async function hinzufuegen(
  $: EngineInterface,
  eintraege: Neu[],
  sitzung?: string,
  sitzungApp?: string,
): Promise<{ dazu: number; doppelt: number; fehler: string }> {
  let dazu = 0
  let doppelt = 0
  let fehler = ''
  const gruppen = new Map<string, Neu[]>()
  for (const e of eintraege) gruppen.set(e.slug, [...(gruppen.get(e.slug) ?? []), e])
  for (const [slug, gruppe] of gruppen) {
    const ergebnis = await aendern(
      $,
      slug,
      (alt, tag) => {
        const basis: Liste = alt ?? { slug, projekt: gruppe[0]?.projekt ?? slug, punkte: [] }
        const bekannt = new Set(basis.punkte.map(p => norm(p.text)))
        const ids = new Set(basis.punkte.map(p => p.id))
        const neue: Punkt[] = []
        for (const e of gruppe) {
          const n = norm(e.text)
          if (n === '' || bekannt.has(n)) {
            doppelt++
            continue
          }
          if (dazu >= MAX_NEU) break
          bekannt.add(n)
          const id = neueId(e.text, ids)
          ids.add(id)
          dazu++
          neue.push({
            id,
            text: e.text.trim(),
            ...(e.kontext !== undefined && e.kontext.trim() !== '' ? { kontext: e.kontext.trim() } : {}),
            isDone: false,
            ...(e.chat !== undefined && CHAT.test(e.chat) ? { chat: e.chat } : {}),
            ...(sitzung !== undefined ? { sitzung } : {}),
            ...(sitzungApp !== undefined ? { sitzungApp } : {}),
            erstellt: tag,
          })
        }
        return neue.length > 0 ? { ...basis, punkte: [...basis.punkte, ...neue] } : undefined
      },
      `${gruppe[0]?.projekt ?? slug}: eingetragen`,
    )
    if (ergebnis !== '' && ergebnis !== 'Nichts geändert.') fehler = ergebnis
  }
  return { dazu, doppelt, fehler }
}

async function erledigen($: EngineInterface, verweise: Verweis[]): Promise<number> {
  let anzahl = 0
  const gruppen = new Map<string, string[]>()
  for (const v of verweise) gruppen.set(v.slug, [...(gruppen.get(v.slug) ?? []), v.id])
  for (const [slug, ids] of gruppen) {
    await aendern(
      $,
      slug,
      (alt, tag) => {
        if (!alt) return undefined
        let geaendert = false
        const punkte = alt.punkte.map(p => {
          if (!ids.includes(p.id) || p.isDone) return p
          geaendert = true
          anzahl++
          return { ...p, isDone: true, erledigtAm: tag, geaendert: tag }
        })
        return geaendert ? { ...alt, punkte } : undefined
      },
      `${slug}: abgehakt`,
    )
  }
  return anzahl
}

function projekteText(alle: Liste[]): string {
  if (alle.length === 0) return 'Noch keine Projekte.'
  return alle.map(l => `${l.projekt} (slug ${l.slug})`).join(', ')
}

// Öffnet den Chat in der Claude-App auf dem Mac statt im Browser.
// Die Sitzung der Desktop-App, in der diese Mod gerade läuft; leer im Terminal und ohne App
async function appSitzung($: EngineInterface): Promise<string | undefined> {
  try {
    const { stdout } = await $.process.run(['sh', '-c', 'printf %s "$CLAUDE_CODE_HOST_SESSION_ID"'])
    return APP_SITZUNG.test(stdout) ? stdout : undefined
  } catch {
    return undefined
  }
}

// Öffnet die Sitzung, in der der Punkt entstand, in der Desktop-App
async function zurSitzung($: EngineInterface, id: string) {
  if (!APP_SITZUNG.test(id)) return
  const r = await $.process.run(['open', `claude://claude.ai/epitaxy/${id}`])
  if (r.exitCode !== 0) await update($, meldung, () => 'Sitzung konnte nicht in der App geöffnet werden.')
}

async function zumChat($: EngineInterface, id: string) {
  const r = await $.process.run(['open', `claude://claude.ai/chat/${id}`])
  if (r.exitCode !== 0) await update($, meldung, () => 'Chat konnte nicht in der App geöffnet werden.')
}

// „Frage dazu“ legt die Frage nur ins Eingabefeld; abgeschickt wird sie von der Person selbst.
// So wird gespeicherter Text nie ungesehen zu einer eigenen Nachricht an Claude.
async function frageEinfuegen($: EngineInterface, text: string) {
  const r = await $.prompt.fill({ text })
  await update($, meldung, () => (r.isFilled ? 'Frage steht im Eingabefeld – zum Abschicken Enter drücken.' : 'Frage konnte nicht ins Eingabefeld gelegt werden.'))
}

export const register: Register = (on, options) => {
  einstellen(options)

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'offene-punkte', description: 'Seitenleiste „Offene Punkte“ öffnen' })
    await $.tool.register({
      name: 'punkte_setzen',
      isDeferred: false,
      description:
        `Setzt die Liste „Offene Punkte“ von ${VORNAME} für ein Projekt vollständig neu (eigene To-dos, kurz, auf Deutsch). Für einzelne neue Punkte punkte_hinzufuegen nehmen. ` +
        'slug ist der Dateiname ohne .json, nur Kleinbuchstaben, Ziffern und Bindestriche (z. B. website-bauen), projekt der Anzeigename. ' +
        'Gib die vollständige Liste an; Punkte mit gleicher id behalten Status und Chat-Link, außer isDone bzw. chat ist gesetzt. ' +
        'Gib bei neuen Punkten möglichst den Link des Chats an, in dem sie entstanden sind.',
      inputSchema: {
        type: 'object',
        properties: {
          slug: { type: 'string', pattern: SLUG.source },
          projekt: { type: 'string' },
          punkte: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', pattern: ID.source },
                text: { type: 'string', description: 'Kurzer Titel, höchstens etwa 6 Wörter' },
                kontext: { type: 'string', description: '1–3 Sätze: worum es geht, nächster Schritt, Anlass' },
                isDone: { type: 'boolean' },
                chat: { type: 'string', description: 'Link zum Chat, in dem der Punkt entstanden ist (https://claude.ai/chat/…)' },
              },
              required: ['id', 'text'],
            },
          },
        },
        required: ['slug', 'projekt', 'punkte'],
      },
    })
    await $.tool.register({
      name: 'punkte_hinzufuegen',
      isDeferred: false,
      description:
        `Trägt neue offene Punkte in die Liste von ${VORNAME} ein, nach Zustimmung im Chat; Doppelte werden übersprungen. ` +
        'slug: vorhandenes Projekt oder „allgemein“ (projekt „Allgemein“).',
      inputSchema: {
        type: 'object',
        properties: {
          punkte: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                slug: { type: 'string', pattern: SLUG.source },
                projekt: { type: 'string' },
                text: { type: 'string', description: 'Kurzer Titel, höchstens etwa 6 Wörter' },
                kontext: { type: 'string', description: '1–3 Sätze: worum es geht, nächster Schritt, Anlass' },
                chat: { type: 'string', description: 'Link zum Chat, falls bekannt (https://claude.ai/chat/…)' },
              },
              required: ['slug', 'projekt', 'text'],
            },
          },
        },
        required: ['punkte'],
      },
    })
    await $.tool.register({
      name: 'punkte_erledigt',
      isDeferred: false,
      description: `Hakt Punkte in der Liste von ${VORNAME} ab, die im Gespräch erledigt wurden (slug und id des Punkts).`,
      inputSchema: {
        type: 'object',
        properties: {
          punkte: {
            type: 'array',
            items: { type: 'object', properties: { slug: { type: 'string' }, id: { type: 'string' } }, required: ['slug', 'id'] },
          },
        },
        required: ['punkte'],
      },
    })
    await $.tool.register({
      name: 'punkte_klaeren',
      isDeferred: false,
      description:
        `Trägt das Ergebnis ein, nachdem du einen als veraltet markierten Punkt mit ${VORNAME} geklärt hast: ` +
        'aktion „streichen“ (löschen), „offen“ (Markierung weg, optional mit neuem text) oder „erledigt“ (abhaken).',
      inputSchema: {
        type: 'object',
        properties: {
          slug: { type: 'string', pattern: SLUG.source },
          id: { type: 'string' },
          aktion: { type: 'string', enum: ['streichen', 'offen', 'erledigt'] },
          text: { type: 'string', description: 'Neuer Wortlaut, nur bei aktion „offen“' },
        },
        required: ['slug', 'id', 'aktion'],
      },
    })
    const started = await next(e)
    ORDNER = (e.cwd ?? '').split('/').filter(x => x !== '').pop() ?? ''
    void laden($)
    void leisteAuf($)
    return started
  })

  on('command.run', { command: 'offene-punkte' }, async $ => {
    await laden($)
    const r = await leisteAuf($)
    return { text: r.isPlaced ? 'Seitenleiste geöffnet.' : `Nicht angezeigt: ${'reason' in r ? r.reason : 'unbekannt'}` }
  })

  // Die Regel steht in jedem Systemprompt einer sichtbaren Sitzung (nicht bei `claude -p`, etwa aus n8n).
  on('prompt.compose', async ($, e, next) => {
    const r = await next(e)
    if (e.surfaces.length === 0) return r
    return { ...r, sections: [...r.sections, { id: 'openpoints:regeln', text: REGELN + ordnerRegel(), scope: 'session' as const }] }
  })

  on('tool.call', { tool: TOOL_SETZEN }, async ($, e) => {
    const input = e as unknown as Eingabe
    if (!SLUG.test(input.slug)) return { deny: `Ungültiger slug „${input.slug}“: nur Kleinbuchstaben, Ziffern und Bindestriche.` }
    const falscheId = input.punkte.find(p => typeof p.id !== 'string' || !ID.test(p.id))
    if (falscheId) return { deny: 'Ungültige id eines Punkts: nur Kleinbuchstaben, Ziffern und Bindestriche, höchstens 80 Zeichen.' }
    const sitzung = await $.session.id()
    const sitzungApp = await appSitzung($)
    const neu = (alt: Liste | undefined, tag: string): Liste => ({
      slug: input.slug,
      projekt: input.projekt,
      punkte: input.punkte.map(p => {
        const vorher = alt?.punkte.find(a => a.id === p.id)
        // Nur Adressen echter Claude-Chats übernehmen (wie bei punkte_hinzufuegen); sonst bleibt der alte
        const chat = p.chat !== undefined && CHAT.test(p.chat) ? p.chat : vorher?.chat
        const isDone = p.isDone ?? vorher?.isDone ?? false
        const anders = vorher === undefined || vorher.text !== p.text || vorher.isDone !== isDone
        return {
          ...(vorher ?? {}),
          id: p.id,
          text: p.text,
          ...(p.kontext !== undefined && p.kontext.trim() !== '' ? { kontext: p.kontext.trim() } : {}),
          isDone,
          ...(chat !== undefined ? { chat } : {}),
          ...(anders && vorher !== undefined ? { geaendert: tag } : {}),
          ...(vorher === undefined ? { sitzung } : {}),
          ...(vorher === undefined && sitzungApp !== undefined ? { sitzungApp } : {}),
          ...(isDone && vorher?.isDone !== true ? { erledigtAm: tag } : {}),
        }
      }),
    })
    const fehler = await aendern($, input.slug, neu, `${input.projekt}: Liste aktualisiert`)
    if (fehler !== '') return { result: `Liste „${input.projekt}“: ${fehler}` }
    const gespeichert = (await read($, listen)).find(l => l.slug === input.slug)
    const punkte = gespeichert?.punkte ?? []
    const offen = punkte.filter(p => !p.isDone).length
    return { result: `Liste „${input.projekt}“ gespeichert: ${offen} offen, ${punkte.length - offen} erledigt.` }
  })

  on('tool.call', { tool: TOOL_HINZU }, async ($, e) => {
    const input = e as unknown as { punkte: Neu[] }
    const falsch = input.punkte.find(p => !SLUG.test(p.slug))
    if (falsch) return { deny: `Ungültiger slug „${falsch.slug}“: nur Kleinbuchstaben, Ziffern und Bindestriche.` }
    const r = await hinzufuegen($, input.punkte, await $.session.id(), await appSitzung($))
    const projekte = projekteText(await read($, listen))
    const teile = [`${r.dazu} eingetragen`, ...(r.doppelt > 0 ? [`${r.doppelt} schon vorhanden`] : []), ...(r.fehler !== '' ? [r.fehler] : [])]
    return { result: `${teile.join(', ')}. Projekte: ${projekte}.` }
  })

  on('tool.call', { tool: TOOL_ERLEDIGT }, async ($, e) => {
    const input = e as unknown as { punkte: Verweis[] }
    const n = await erledigen($, input.punkte.filter(p => SLUG.test(p.slug)))
    return { result: `${n} abgehakt.` }
  })

  on('tool.call', { tool: TOOL_KLAEREN }, async ($, e) => {
    const input = e as unknown as { slug: string; id: string; aktion: 'streichen' | 'offen' | 'erledigt'; text?: string }
    if (!SLUG.test(input.slug)) return { deny: `Ungültiger slug „${input.slug}“: nur Kleinbuchstaben, Ziffern und Bindestriche.` }
    const projekt = (await read($, listen)).find(l => l.slug === input.slug)?.projekt ?? input.slug
    let r: string
    if (input.aktion === 'streichen') {
      r = await weg($, input.slug, input.id, input.id, projekt)
    } else {
      r = await punktAendern(
        $,
        input.slug,
        input.id,
        (p, tag) => {
          const { veraltet: _v, ...rest } = p
          if (input.aktion === 'erledigt') return { ...rest, isDone: true, erledigtAm: tag }
          return input.text !== undefined && input.text.trim() !== '' ? { ...rest, text: input.text.trim() } : rest
        },
        `${projekt}: geklärt (${input.aktion}) – ${input.id}`,
      )
    }
    if (r === 'Nichts geändert.') return { result: `Punkt ${input.id} in ${input.slug} nicht gefunden.` }
    return { result: r === '' ? `Punkt ${input.id}: ${input.aktion}.` : r }
  })

  // Schmales Band über dem Eingabefeld: immer sichtbare Erinnerung.
  // Schließt die Person die Seitenleiste selbst (X), zeigt das Band wieder „Öffnen“
  on('ui.close', { id: PANE }, async ($, e, next) => {
    const r = await next(e)
    await update($, offen, () => false)
    return r
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const alle = await read($, listen)
    const teile = alle.map(l => ({ projekt: l.projekt, n: l.punkte.filter(p => !p.isDone && p.veraltet === undefined).length })).filter(x => x.n > 0)
    if (teile.length === 0) return next(e)
    // Was andere Mods hier zeichnen (z. B. die Nutzungsleiste), bleibt darunter stehen
    const below = await next(e)
    const { Box, Text, Button, Markdown } = $.ui.resolve(e)
    const istOffen = await read($, offen)
    const wort = istOffen ? 'Einklappen' : 'Öffnen'
    const oeffnen = () => void (istOffen ? leisteZu($) : leisteAuf($))
    // Kleiner Text-Link statt Knopf (die App zeichnet Knöpfe in fester Größe), auf schmalem grauem Streifen
    // wie der eingeklappte Streifen der Nutzungsleiste.
    // Gibt die App den Klick nicht weiter, öffnet der Link das Listen-Repo im Browser.
    const ziel = DATEN.replace(/\.git$/, '')
    // Bis drei Projekte einzeln; darüber nur die Summe, damit das Band einzeilig bleibt
    const summe = teile.reduce((n, x) => n + x.n, 0)
    const bandText = teile.length <= BAND_MAX ? teile.map(x => `${x.projekt} ${x.n}`).join(' · ') : `${summe} in ${teile.length} Projekten`
    const knopf =
      e.surface === 'terminal' || !LINK_BASIS.test(ziel) ? (
        <Button key="band-oeffnen" onPress={oeffnen}>
          {wort}
        </Button>
      ) : (
        <Markdown key="band-oeffnen" text={`[${wort}](${ziel})`} pressableLinks={[ziel]} onLinkPress={oeffnen} />
      )
    return (
      <Box flexDirection="column">
        <Box key="band-zeile" flexDirection="row" alignItems="center" justifyContent="space-between" gap={1} backgroundColor="#3A3A3C" paddingX={1}>
          <Box key="band-text" flexShrink={1}>
            <Text dimColor wrap="truncate-end">
              Offene Punkte: {bandText}
            </Text>
          </Box>
          {/* Öffnen/Einklappen ganz rechts; feste Breite, damit das Wort nie umbricht */}
          <Box key="band-knopf" flexShrink={0}>
            {knopf}
          </Box>
        </Box>
        {below}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const elemente = $.ui.resolve(e)
    const { Box, Text, Button, Link, Markdown } = elemente
    // Das Terminal kann keine Grafik: dort keine Trennlinien
    const Svg = e.surface !== 'terminal' && 'Svg' in elemente ? elemente.Svg : undefined
    const alle = await read($, listen)
    const offeneBereiche = await read($, auf)
    const hinweis = await read($, meldung)
    const zeit = await read($, stand)
    const tag = await heute($)
    const sitzung = await $.session.id()
    // Auf dem Handy liefe `open` auf dem Mac, nicht auf dem Handy: dort nur der Web-Link.
    const inApp = e.surface !== 'mobile'
    // Kleine blaue Text-Links wie im Band; im Terminal (und ohne https-Repo) Knöpfe.
    const ziel = DATEN.replace(/\.git$/, '')
    const alsLinks = e.surface !== 'terminal' && LINK_BASIS.test(ziel)
    type Aktion = { key: string; label: string; run: () => void; href?: string }
    // Eine Zeile Aktionen, durch „·“ getrennt. Gibt die App einen Klick nicht weiter,
    // öffnet der Link nur das Listen-Repo (bzw. den Chat im Browser).
    const aktionen = (zeile: string, liste: Aktion[]) =>
      alsLinks ? (
        <Box key={zeile} flexDirection="row" alignItems="center" gap={1}>
          {liste.map((a, i) => {
            const href = a.href ?? `${ziel}#${anker(a.key)}`
            return (
              <Box key={`${a.key}-box`} flexDirection="row" alignItems="center" gap={1}>
                {i > 0 ? <Text dimColor>·</Text> : null}
                <Markdown key={a.key} text={`[${a.label}](${href})`} pressableLinks={[href]} onLinkPress={a.run} />
              </Box>
            )
          })}
        </Box>
      ) : (
        <Box key={zeile} flexDirection="row" gap={1}>
          {liste.map(a => (
            <Button key={a.key} onPress={a.run}>
              {a.label}
            </Button>
          ))}
        </Box>
      )
    const umschalten = (bereich: string, istAuf: boolean) => () =>
      void update($, auf, z => (istAuf ? z.filter(s => s !== bereich) : [...z, bereich]))

    const anzahl = alle.reduce((n, l) => n + l.punkte.filter(p => !p.isDone && p.veraltet === undefined).length, 0)
    const veraltet = alle.flatMap(l => l.punkte.filter(p => !p.isDone && p.veraltet !== undefined).map(p => ({ l, p })))
    const erledigt = alle.flatMap(l => l.punkte.filter(p => p.isDone && tageSeit(p.erledigtAm, tag) < ERLEDIGT_TAGE).map(p => ({ l, p })))
    const veraltetAuf = offeneBereiche.includes('veraltet')
    const erledigtAuf = offeneBereiche.includes('erledigt')

    // Pfeil zum Auf- und Zuklappen, rechts in der Zeile: ► zu, ▼ offen
    // Eigene feste Spalte, damit alle Pfeile senkrecht untereinander stehen und nicht abgeschnitten werden
    const pfeil = (key: string, istZu: boolean, run: () => void) => (
      <Box key={`${key}-spalte`} width={2} flexShrink={0} flexDirection="row" justifyContent="center">
        {alsLinks ? (
          <Markdown key={key} text={`[${istZu ? PFEIL_ZU : PFEIL_AUF}](${ziel}#${anker(key)})`} pressableLinks={[`${ziel}#${anker(key)}`]} onLinkPress={run} />
        ) : (
          <Button key={key} onPress={run}>
            {istZu ? PFEIL_ZU : PFEIL_AUF}
          </Button>
        )}
      </Box>
    )
    const kopf = (key: string, titel: string, n: number, istZu: boolean, run: () => void, grau: boolean) => (
      <Box key={key} flexDirection="row" alignItems="center" justifyContent="space-between" gap={1} paddingX={1} {...(grau ? { backgroundColor: '#3A3A3C' } : {})}>
        <Text {...(grau ? {} : { dimColor: true, size: 'caption' as const })}>
          {titel} <Text dimColor>{grau ? n : `(${n})`}</Text>
        </Text>
        {pfeil(`${key}-link`, istZu, run)}
      </Box>
    )

    return (
      <Box flexDirection="column" gap={1}>
        {/* Eigene Überschrift: die Desktop-App beschriftet den Tab nur mit „Plugin“ */}
        <Box key="titel">
          <Text size="heading" weight="semibold">{TITLE}</Text>
        </Box>
        <Box key="oben" flexDirection="row" alignItems="center" justifyContent="space-between" gap={1}>
          <Text size="caption" dimColor>
            {anzahl} offen{zeit !== '' ? ` · Stand ${zeit}` : ''}
          </Text>
          {aktionen('oben-aktionen', [{ key: 'reload', label: 'Aktualisieren', run: () => void laden($) }])}
        </Box>
        {hinweis !== '' && <Text size="caption" dimColor>{hinweis}</Text>}
        {alle.length === 0 && <Text dimColor>Noch keine Listen.</Text>}
        {alle.map(l => {
          const offenePunkte = l.punkte.filter(p => !p.isDone && p.veraltet === undefined)
          if (offenePunkte.length === 0) return null
          // Projekte sind beim Öffnen der Seitenleiste eingeklappt
          const istZu = !offeneBereiche.includes(`liste:${l.slug}`)
          return (
            <Box key={`liste-${l.slug}`} flexDirection="column" gap={1}>
              {kopf(`fold-${l.slug}`, l.projekt, offenePunkte.length, istZu, umschalten(`liste:${l.slug}`, !istZu), true)}
              {!istZu && offenePunkte.map((p, nr) => {
                const chatId = p.chat !== undefined ? CHAT.exec(p.chat)?.[1] : undefined
                const chatUrl = chatId !== undefined ? `https://claude.ai/chat/${chatId}` : undefined
                const alt = tageSeit(p.geaendert ?? p.erstellt, tag) >= ALT_TAGE
                const liste: Aktion[] = [
                  { key: `done-${l.slug}-${p.id}`, label: 'Erledigt', run: () => void mitMeldung($, `Hake ab: ${p.text}`, `Abgehakt: ${p.text}`, () => setzeStatus($, l.slug, p.id, true, p.text, l.projekt)) },
                  { key: `stale-${l.slug}-${p.id}`, label: 'Veraltet', run: () => void mitMeldung($, `Markiere: ${p.text}`, `Als veraltet markiert: ${p.text}`, () => veraltetSetzen($, l.slug, p.id, true, p.text, l.projekt)) },
                  // In der App öffnet „Zum Chat“ den Chat in der Claude-App; sonst im Browser
                  ...(alsLinks && inApp && chatId !== undefined && chatUrl !== undefined ? [{ key: `chat-${l.slug}-${p.id}`, label: 'Zum Chat', href: chatUrl, run: () => void zumChat($, chatId) }] : []),
                  ...(!alsLinks && inApp && chatId !== undefined ? [{ key: `chat-${l.slug}-${p.id}`, label: 'Zum Chat', run: () => void zumChat($, chatId) }] : []),
                  // „Zur Sitzung“ öffnet die Sitzung der Desktop-App, in der der Punkt entstand (nicht am Handy)
                  ...(inApp && p.sitzungApp !== undefined && APP_SITZUNG.test(p.sitzungApp)
                    ? [{ key: `sitzung-${l.slug}-${p.id}`, label: 'Zur Sitzung', run: () => void zurSitzung($, p.sitzungApp ?? '') }]
                    : []),
                  ...(p.sitzung !== undefined && p.sitzung === sitzung
                    ? [{ key: `ask-${l.slug}-${p.id}`, label: 'Frage dazu', run: () => void frageEinfuegen($, `Frage zu „${p.text}“ (${l.projekt}): Wie gehe ich da genau vor?`) }]
                    : []),
                ]
                // Zugeklappt nur der Titel; aufgeklappt Kontext und Links
                const bereich = `punkt:${l.slug}:${p.id}`
                const istAuf = offeneBereiche.includes(bereich)
                return (
                  <Box key={`punkt-${l.slug}-${p.id}`} flexDirection="column" gap={1}>
                    {nr > 0 && Svg !== undefined && (
                      <Box key={`linie-${l.slug}-${p.id}`} overflow="hidden">
                        <Svg source={LINIE} alt="" height={1} />
                      </Box>
                    )}
                    <Box key={`titel-${l.slug}-${p.id}`} flexDirection="row" alignItems="flex-start" justifyContent="space-between" gap={1} paddingX={1}>
                      <Box flexShrink={1}>
                        <Text>{alt ? '(alt?) ' : ''}{p.text}</Text>
                      </Box>
                      {pfeil(`pt-${l.slug}-${p.id}`, !istAuf, umschalten(bereich, istAuf))}
                    </Box>
                    {istAuf && (
                      <Box key={`details-${l.slug}-${p.id}`} flexDirection="column" paddingX={1}>
                        {p.kontext !== undefined && <Text dimColor>{p.kontext}</Text>}
                        {aktionen(`akt-${l.slug}-${p.id}`, liste)}
                        {/* Web-Link zum Chat: auf dem Handy und im Terminal; in der App steckt er in „Zum Chat“ */}
                        {chatUrl !== undefined && (!alsLinks || !inApp) && <Link href={chatUrl}>Zum Chat</Link>}
                      </Box>
                    )}
                  </Box>
                )
              })}
            </Box>
          )
        })}
        {veraltet.length > 0 && kopf('bereich-veraltet', 'Veraltet', veraltet.length, !veraltetAuf, umschalten('veraltet', veraltetAuf), false)}
        {veraltetAuf && veraltet.map(({ l, p }) => (
          <Box key={`veraltet-${l.slug}-${p.id}`} flexDirection="row" alignItems="center" justifyContent="space-between" gap={1}>
            <Text dimColor>{p.text}</Text>
            {aktionen(`akt-unstale-${l.slug}-${p.id}`, [{ key: `unstale-${l.slug}-${p.id}`, label: 'Zurück', run: () => void mitMeldung($, `Hole zurück: ${p.text}`, `Wieder offen: ${p.text}`, () => veraltetSetzen($, l.slug, p.id, false, p.text, l.projekt)) }])}
          </Box>
        ))}
        {erledigt.length > 0 && kopf('bereich-erledigt', 'Erledigt', erledigt.length, !erledigtAuf, umschalten('erledigt', erledigtAuf), false)}
        {erledigtAuf && erledigt.map(({ l, p }) => (
          <Box key={`erledigt-${l.slug}-${p.id}`} flexDirection="row" alignItems="center" justifyContent="space-between" gap={1}>
            <Text dimColor>✓ {p.text}</Text>
            {aktionen(`akt-undo-${l.slug}-${p.id}`, [{ key: `undo-${l.slug}-${p.id}`, label: 'Zurück', run: () => void mitMeldung($, `Hole zurück: ${p.text}`, `Wieder offen: ${p.text}`, () => setzeStatus($, l.slug, p.id, false, p.text, l.projekt)) }])}
          </Box>
        ))}
      </Box>
    )
  })
}
