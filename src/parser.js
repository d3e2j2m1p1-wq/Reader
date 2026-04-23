// Lazy-load pdfjs to avoid blocking
let pdfjsLib = null

async function getPdfjs() {
  if (!pdfjsLib) {
    pdfjsLib = await import('pdfjs-dist')
    pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
      'pdfjs-dist/build/pdf.worker.mjs',
      import.meta.url
    ).href
  }
  return pdfjsLib
}

export async function parseFile(file) {
  const ext = file.name.split('.').pop().toLowerCase()

  if (ext === 'pdf') return parsePDF(file)
  if (ext === 'docx') return parseDOCX(file)
  if (['html', 'htm'].includes(ext)) return parseHTML(file)
  return parseText(file)
}

async function parsePDF(file) {
  const pdfjs = await getPdfjs()
  const buffer = await file.arrayBuffer()
  const pdf = await pdfjs.getDocument({ data: buffer }).promise
  let text = ''
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i)
    const content = await page.getTextContent()
    const pageText = content.items.map((item) => item.str).join(' ')
    text += pageText + '\n\n'
  }
  return text.trim()
}

async function parseDOCX(file) {
  const mammoth = await import('mammoth')
  const buffer = await file.arrayBuffer()
  const result = await mammoth.extractRawText({ arrayBuffer: buffer })
  return result.value.trim()
}

async function parseHTML(file) {
  const raw = await file.text()
  const doc = new DOMParser().parseFromString(raw, 'text/html')
  doc.querySelectorAll('script,style,noscript').forEach((el) => el.remove())
  return (doc.body.innerText || doc.body.textContent || '').trim()
}

async function parseText(file) {
  return (await file.text()).trim()
}

export function splitSentences(text) {
  // Normalize whitespace
  const normalized = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  // Split on sentence-ending punctuation followed by whitespace or newlines
  const parts = normalized.match(/[^.!?…]+(?:[.!?…]+(?:\s|$)|\n\n|$)/g) || [normalized]
  return parts
    .map((s) => s.replace(/\n+/g, ' ').trim())
    .filter((s) => s.length > 2)
}
