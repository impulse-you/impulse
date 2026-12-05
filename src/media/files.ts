// Reading files the person sent (R2.11). Photos and small PDFs are shown to
// the model directly; this tool covers the rest, so "summarise this deck"
// gets an answer straight away: Office files (PowerPoint, Word, Excel), big
// PDFs, text and data files, phone photo formats (HEIC), and ordinary audio.
// Conversion runs on the person's private computer; audio is transcribed.
import type { Tool } from '../agent/claude.ts'
import { e2b } from '../computer/machines.ts'
import { getObject } from '../storage/r2.ts'
import { safeName } from '../storage/keys.ts'
import { shq } from '../computer/shell.ts'
import { messages } from '../db/repo.ts'
import { transcribe } from '../voice/speech.ts'

const MAX_TEXT = 24_000
type Run = { stdout: string; stderr: string; exitCode: number }

/** Runs on the person's computer: prints the text of a document, any common format. */
const EXTRACT = String.raw`
import re, subprocess, sys, zipfile, html, os, glob, shutil
p = sys.argv[1]; ext = p.rsplit('.', 1)[-1].lower()
def strip(x): return html.unescape(re.sub(r'<[^>]+>', '', x))
def pdf(path): return subprocess.run(['pdftotext', '-layout', path, '-'], capture_output=True, text=True).stdout
def natural(n): return [int(t) if t.isdigit() else t for t in re.split(r'(\d+)', n)]
out = ''
try:
    if ext == 'pdf':
        out = pdf(p)
    elif ext in ('pptx', 'ppsx'):
        z = zipfile.ZipFile(p)
        for i, n in enumerate(sorted([n for n in z.namelist() if re.match(r'ppt/slides/slide\d+\.xml$', n)], key=natural), 1):
            x = z.read(n).decode('utf8', 'ignore')
            lines = [''.join(strip(t) for t in re.findall(r'<a:t[^>]*>.*?</a:t>', para, flags=re.S)) for para in re.findall(r'<a:p[ >].*?</a:p>', x, flags=re.S)]
            out += f'--- Slide {i} ---\n' + '\n'.join(l for l in lines if l.strip()) + '\n'
            note = n.replace('slides/slide', 'notesSlides/notesSlide')
            if note in z.namelist():
                t = ' '.join(strip(t) for t in re.findall(r'<a:t[^>]*>.*?</a:t>', z.read(note).decode('utf8', 'ignore'), flags=re.S)).strip()
                if t: out += f'(speaker notes: {t})\n'
    elif ext == 'docx':
        x = zipfile.ZipFile(p).read('word/document.xml').decode('utf8', 'ignore')
        for para in re.findall(r'<w:p[ >].*?</w:p>', x, flags=re.S):
            out += ''.join(strip(t) for t in re.findall(r'<w:t[^>]*>.*?</w:t>', para.replace('<w:tab/>', '<w:t>\t</w:t>'), flags=re.S)) + '\n'
    elif ext in ('xlsx', 'xlsm'):
        z = zipfile.ZipFile(p)
        shared = []
        if 'xl/sharedStrings.xml' in z.namelist():
            shared = [''.join(strip(t) for t in re.findall(r'<t[^>]*>.*?</t>', si, flags=re.S)) for si in re.findall(r'<si>.*?</si>', z.read('xl/sharedStrings.xml').decode('utf8', 'ignore'), flags=re.S)]
        names = re.findall(r'<sheet [^>]*name="([^"]*)"', z.read('xl/workbook.xml').decode('utf8', 'ignore'))
        for i, n in enumerate(sorted([n for n in z.namelist() if re.match(r'xl/worksheets/sheet\d+\.xml$', n)], key=natural)):
            out += f'--- Sheet: {html.unescape(names[i]) if i < len(names) else i + 1} ---\n'
            for row in re.findall(r'<row[ >].*?</row>', z.read(n).decode('utf8', 'ignore'), flags=re.S)[:300]:
                cells = []
                for attrs, body in re.findall(r'<c ([^>]*?)(?:/>|>(.*?)</c>)', row, flags=re.S):
                    v = re.search(r'<v>(.*?)</v>', body or '', flags=re.S)
                    t = re.search(r'<t[^>]*>(.*?)</t>', body or '', flags=re.S)
                    val = v.group(1) if v else (strip(t.group(1)) if t else '')
                    if 't="s"' in attrs and val.isdigit() and int(val) < len(shared): val = shared[int(val)]
                    cells.append(html.unescape(val))
                if any(c.strip() for c in cells): out += '\t'.join(cells) + '\n'
    elif ext in ('txt', 'md', 'csv', 'tsv', 'json', 'xml', 'html', 'htm', 'log', 'ics', 'vcf', 'yaml', 'yml', 'rtf'):
        out = open(p, errors='ignore').read()
        if ext in ('html', 'htm', 'xml'): out = re.sub(r'\s+', ' ', strip(re.sub(r'<(script|style)[^>]*>.*?</\1>', '', out, flags=re.S)))
    if not out.strip() and shutil.which('soffice'):
        d = '/home/user/inbox/.convert'; os.makedirs(d, exist_ok=True)
        subprocess.run(['soffice', '--headless', '--convert-to', 'pdf', '--outdir', d, p], capture_output=True, timeout=120)
        made = glob.glob(d + '/*.pdf')
        if made: out = pdf(made[0]); os.remove(made[0])
except Exception as e:
    out = out or f'(could not read: {e})'
print(out if out.strip() else '(no readable text found in this file)')
`

const IMAGE = /\.(heic|heif|tiff?|bmp|avif|jpe?g|png|webp|gif)$/i
const AUDIO = /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac|amr|weba)$/i

export function fileTools(userId: string): Tool[] {
  return [
    {
      name: 'files_sent',
      description: 'List the files the person has sent you, newest first, each with the date, the channel, who it came from (for mail) and the message it arrived with. Use it when they refer to a file from earlier ("the deck I sent last week", "that invoice from the landlord") to find its id, then open it with read_attachment.',
      input_schema: { type: 'object', properties: { search: { type: 'string', description: 'Optional words to look for in the file name or the message.' } }, additionalProperties: false },
      async run(i) {
        const q = String(i.search ?? '').toLowerCase().trim()
        const rows = (await messages.withFiles(userId, 80)).flatMap((m) => {
          const meta = m.meta as { attachments?: Array<{ url: string; mime: string; name?: string }>; from?: string } | null
          return (meta?.attachments ?? []).filter((a) => a.url.startsWith('r2:')).map((a) => ({
            line: `${m.createdAt.toISOString().slice(0, 16).replace('T', ' ')} UTC | ${m.channel}${meta?.from ? ` from ${meta.from}` : ''} | ${a.name ?? a.mime} | ${a.url} | with: ${(m.body ?? '').replace(/\s+/g, ' ').slice(0, 120) || '(no text)'}`,
          }))
        }).filter((r) => !q || q.split(/\s+/).every((w) => r.line.toLowerCase().includes(w)))
        return rows.length ? rows.slice(0, 30).map((r) => r.line).join('\n') : 'No files found.'
      },
    },
    {
      name: 'read_attachment',
      description: 'Read a file the person sent (an attachment id like r2:inbound/…) when you can\'t already see it: PowerPoint, Word, Excel, CSV and text files, large PDFs, iPhone HEIC photos, and audio files such as a recording or a song. Returns the text (slides, pages, sheets), the picture, or a transcript of the audio. Photos and small PDFs shown to you directly don\'t need this; a video needs a task (watch_video).',
      input_schema: { type: 'object', properties: { id: { type: 'string', description: 'The attachment id, e.g. r2:inbound/…' } }, required: ['id'], additionalProperties: false },
      async run(i) {
        const key = String(i.id).replace(/^r2:/, '')
        if (!key.startsWith(`inbound/${userId}/`)) throw new Error('No such attachment for this person.')
        const o = await getObject(key)
        if (!o) throw new Error('The attachment is gone.')
        const mime = o.contentType ?? ''
        if (mime.startsWith('audio/') || AUDIO.test(key)) {
          if (o.data.length > 24 * 1024 * 1024) throw new Error('That recording is too long to transcribe in one go. Start a task to split it.')
          const t = await transcribe(o.data, mime || 'audio/mpeg')
          return t.text.trim() ? `Transcript${t.language ? ` (${t.language})` : ''}:\n${t.text.slice(0, MAX_TEXT)}` : 'No speech could be heard in it (it may be music without words).'
        }
        if (mime.startsWith('video/')) throw new Error('That is a video: start a task to watch it (watch_video with this id).')
        const sbx = await e2b().ensure(userId, 'computer')
        // Named safely, and quoted too: files kept before names were made safe can still hold a quote or a "$(".
        const name = safeName(key.split('/').pop()!)
        const path = `/home/user/inbox/${name}`
        await sbx.commands.run('mkdir -p /home/user/inbox')
        await sbx.files.write(path, new Blob([Buffer.from(o.data)]))
        const sh = async (cmd: string): Promise<Run> => {
          try {
            return (await sbx.commands.run(cmd, { timeoutMs: 180_000 })) as Run
          } catch (err) {
            const e = err as { stdout?: string; stderr?: string; message?: string }
            return { stdout: e.stdout ?? '', stderr: e.stderr ?? e.message ?? '', exitCode: 1 }
          }
        }
        if (mime.startsWith('image/') || IMAGE.test(name)) {
          const r = await sh(`convert ${shq(`${path}[0]`)} -auto-orient -resize '1600x1600>' -quality 85 /home/user/inbox/.view.jpg && base64 -w0 /home/user/inbox/.view.jpg`)
          if (!r.stdout.trim()) throw new Error(`That image could not be opened (${r.stderr.slice(0, 120)}).`)
          return [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: r.stdout.trim() } }] as never
        }
        await sbx.files.write('/home/user/inbox/.extract.py', EXTRACT)
        const r = await sh(`python3 /home/user/inbox/.extract.py ${shq(path)}`)
        const text = r.stdout.trim()
        if (!text) throw new Error(`That file could not be read (${r.stderr.slice(0, 160) || 'unknown format'}). Start a task to open it another way.`)
        return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n\n(The file continues: ${text.length} characters in all. It is saved at ${path} on the computer; start a task to work through the whole of it.)` : text
      },
    },
  ]
}
