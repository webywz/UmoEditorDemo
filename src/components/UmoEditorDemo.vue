<script setup lang="ts">
import { ref, onMounted, computed, onBeforeUnmount } from 'vue'
import { UmoEditor } from '@umoteam/editor'

// 声明全局 mammoth 类型
declare const mammoth: {
  convertToHtml: (
    input: { arrayBuffer: ArrayBuffer },
    options?: { convertImage?: any },
  ) => Promise<{
    value: string
    messages: Array<{ type: string; message: string }>
  }>
  images: {
    imgElement: (converter: (image: any) => Promise<{ src: string }>) => any
  }
}

declare const pdfjsLib: {
  getDocument: (params: { data: ArrayBuffer }) => {
    promise: Promise<{
      numPages: number
      getPage: (pageNumber: number) => Promise<{
        getViewport: (params: { scale: number }) => { width: number; height: number }
        render: (params: { canvasContext: CanvasRenderingContext2D; viewport: any }) => { promise: Promise<void> }
      }>
    }>
  }
}

const content = ref('')
const editorRef = ref()
const isLoading = ref(false)
const loadingText = ref('正在加载...')
const createdBlobUrls = new Set<string>()
const blobUrlSizeMap = new Map<string, { width: number; height: number }>()

let resolveEditorReady: (() => void) | null = null
const editorReady = new Promise<void>(resolve => {
  resolveEditorReady = resolve
})

function onEditorCreated() {
  resolveEditorReady?.()
  resolveEditorReady = null
}

function onContentError(payload: any) {
  isLoading.value = false
  loadingText.value = '内容解析失败'
  console.error('❌ 编辑器内容解析失败:', payload)
}

const IMAGE_MAX_WIDTH = 1800
const IMAGE_MAX_HEIGHT = 1800
const IMAGE_JPEG_QUALITY = 0.82
const CHUNK_TARGET_LENGTH = 60_000
const CHUNK_BATCH_COUNT = 6

function formatBytes(bytes: number) {
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index++
  }
  return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`
}

async function fetchBlobWithProgress(url: string, onProgress: (loaded: number, total?: number) => void) {
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`下载失败: ${response.status} ${response.statusText}`)
  }

  const totalHeader = response.headers.get('content-length')
  const total = totalHeader ? Number(totalHeader) : undefined

  if (!response.body) {
    const blob = await response.blob()
    onProgress(blob.size, blob.size)
    return blob
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let loaded = 0

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      const buffer = new ArrayBuffer(value.byteLength)
      new Uint8Array(buffer).set(value)
      chunks.push(new Uint8Array(buffer))
      loaded += value.byteLength
      onProgress(loaded, total)
    }
  }

  return new Blob(chunks as any)
}

function createLimiter(max: number) {
  let active = 0
  const queue: Array<() => void> = []

  const next = () => {
    if (active >= max) return
    const run = queue.shift()
    if (!run) return
    active++
    run()
  }

  return {
    async run<T>(task: () => Promise<T>) {
      await new Promise<void>(resolve => {
        queue.push(resolve)
        next()
      })
      try {
        return await task()
      } finally {
        active--
        next()
      }
    },
  }
}

const imageWorkLimiter = createLimiter(2)

async function yieldToBrowser() {
  await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
}

async function waitForPdfjs() {
  let attempts = 0
  while ((typeof pdfjsLib === 'undefined' || typeof pdfjsLib.getDocument !== 'function') && attempts < 50) {
    await new Promise(resolve => setTimeout(resolve, 100))
    attempts++
  }

  if (typeof pdfjsLib === 'undefined' || typeof pdfjsLib.getDocument !== 'function') {
    throw new Error('PDF 解析库未加载')
  }

  const globalWorkerOptions = (pdfjsLib as any).GlobalWorkerOptions
  if (globalWorkerOptions && !globalWorkerOptions.workerSrc) {
    const version = (pdfjsLib as any).version || '4.10.38'
    globalWorkerOptions.workerSrc = `https://unpkg.com/pdfjs-dist@${version}/build/pdf.worker.min.mjs`
  }
}

async function runWhenBrowserIdle() {
  await new Promise<void>(resolve => {
    const requestIdleCallbackFn = (window as any).requestIdleCallback as
      | ((callback: () => void, options?: { timeout?: number }) => void)
      | undefined

    if (typeof requestIdleCallbackFn === 'function') {
      requestIdleCallbackFn(() => resolve(), { timeout: 1200 })
      return
    }

    setTimeout(() => resolve(), 0)
  })
}

async function setEditorContentDeferred(html: string) {
  await editorReady
  await yieldToBrowser()
  await runWhenBrowserIdle()
  const setContent = editorRef.value?.setContent
  if (typeof setContent === 'function') {
    try {
      setContent.call(editorRef.value, html, { emitUpdate: false, focus: false })
      return
    } catch {}
    setContent.call(editorRef.value, html)
  }
}

async function insertEditorContentDeferred(html: string) {
  await editorReady
  await yieldToBrowser()
  await runWhenBrowserIdle()
  const insertContent = editorRef.value?.insertContent
  if (typeof insertContent !== 'function') return false
  try {
    insertContent.call(editorRef.value, html, { emitUpdate: false, focus: false, updateSelection: false })
    return true
  } catch {
    insertContent.call(editorRef.value, html)
    return true
  }
}

function revokeCreatedBlobUrls() {
  for (const url of createdBlobUrls) {
    URL.revokeObjectURL(url)
  }
  createdBlobUrls.clear()
  blobUrlSizeMap.clear()
}

function trackBlobUrl(url: string) {
  createdBlobUrls.add(url)
  return url
}

async function readImageAsBlob(element: any): Promise<Blob> {
  const contentType = element?.contentType || 'application/octet-stream'

  const read = element?.read
  if (typeof read !== 'function') {
    throw new Error('Unsupported mammoth image element: missing read()')
  }

  try {
    const buffer = await read.call(element, 'arrayBuffer')
    if (buffer instanceof ArrayBuffer) {
      return new Blob([buffer], { type: contentType })
    }
  } catch {}

  try {
    const base64 = await read.call(element, 'base64')
    if (typeof base64 === 'string') {
      return base64ToBlob(base64, contentType)
    }
  } catch {}

  const unknown = await read.call(element)
  if (unknown instanceof ArrayBuffer) {
    return new Blob([unknown], { type: contentType })
  }
  if (typeof unknown === 'string') {
    return base64ToBlob(unknown, contentType)
  }

  throw new Error('Unsupported mammoth image read() result')
}

function base64ToBlob(base64: string, contentType: string) {
  const byteCharacters = atob(base64)
  const sliceSize = 1024
  const byteArrays: Uint8Array[] = []

  for (let offset = 0; offset < byteCharacters.length; offset += sliceSize) {
    const slice = byteCharacters.slice(offset, offset + sliceSize)
    const byteNumbers = new Array<number>(slice.length)
    for (let i = 0; i < slice.length; i++) {
      byteNumbers[i] = slice.charCodeAt(i)
    }
    byteArrays.push(new Uint8Array(byteNumbers))
  }

  return new Blob(byteArrays as unknown as ArrayBuffer[], { type: contentType })
}

async function maybeDownscaleImageBlob(blob: Blob) {
  return blob
}

function getImageDimensionsFromBuffer(buffer: ArrayBuffer) {
  const view = new DataView(buffer)
  const u8 = new Uint8Array(buffer)

  if (
    u8.length >= 24 &&
    u8[0] === 0x89 &&
    u8[1] === 0x50 &&
    u8[2] === 0x4e &&
    u8[3] === 0x47 &&
    u8[4] === 0x0d &&
    u8[5] === 0x0a &&
    u8[6] === 0x1a &&
    u8[7] === 0x0a
  ) {
    const width = view.getUint32(16, false)
    const height = view.getUint32(20, false)
    if (width > 0 && height > 0) return { width, height }
  }

  if (u8.length >= 10 && u8[0] === 0x47 && u8[1] === 0x49 && u8[2] === 0x46) {
    const width = view.getUint16(6, true)
    const height = view.getUint16(8, true)
    if (width > 0 && height > 0) return { width, height }
  }

  if (u8.length >= 4 && u8[0] === 0xff && u8[1] === 0xd8) {
    let offset = 2
    while (offset + 4 < u8.length) {
      if (u8[offset] !== 0xff) break
      const marker = u8[offset + 1]
      if (marker === undefined) break
      const length = view.getUint16(offset + 2, false)
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      if (isSof && offset + 9 < u8.length) {
        const height = view.getUint16(offset + 5, false)
        const width = view.getUint16(offset + 7, false)
        if (width > 0 && height > 0) return { width, height }
      }
      if (length < 2) break
      offset += 2 + length
    }
  }

  return null
}

async function getImageDimensionsFromBlob(blob: Blob) {
  const slice = await blob.slice(0, 256 * 1024).arrayBuffer()
  const parsed = getImageDimensionsFromBuffer(slice)
  if (parsed) return parsed

  const bitmap = await createImageBitmap(blob).catch(() => null)
  if (!bitmap) return null
  const size = { width: bitmap.width, height: bitmap.height }
  bitmap.close()
  return size
}

async function recordBlobUrlSize(blobUrl: string, blob: Blob) {
  if (!blob.type.startsWith('image/')) return
  const size = await imageWorkLimiter.run(async () => {
    await yieldToBrowser()
    return await getImageDimensionsFromBlob(blob)
  })
  if (size) blobUrlSizeMap.set(blobUrl, size)
}

function optimizeHtmlForEditor(html: string) {
  const doc = new DOMParser().parseFromString(html, 'text/html')

  const commentWalker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_COMMENT)
  const comments: Comment[] = []
  while (commentWalker.nextNode()) {
    comments.push(commentWalker.currentNode as Comment)
  }
  for (const node of comments) node.parentNode?.removeChild(node)

  doc.querySelectorAll('span').forEach(span => {
    if (span.attributes.length > 0) return
    const parent = span.parentNode
    if (!parent) return
    while (span.firstChild) {
      parent.insertBefore(span.firstChild, span)
    }
    parent.removeChild(span)
  })

  doc.querySelectorAll('p').forEach(p => {
    if (p.querySelector('img,table,video,iframe,svg,math,pre,code')) return
    if ((p.textContent || '').trim() !== '') return
    p.remove()
  })

  doc.querySelectorAll('img').forEach(img => {
    if (!img.getAttribute('loading')) img.setAttribute('loading', 'lazy')
    if (!img.getAttribute('decoding')) img.setAttribute('decoding', 'async')
    const src = img.getAttribute('src') || ''
    if (src.startsWith('blob:')) {
      const size = blobUrlSizeMap.get(src)
      if (size) {
        if (!img.getAttribute('width')) img.setAttribute('width', String(size.width))
        if (!img.getAttribute('height')) img.setAttribute('height', String(size.height))
      }
    }
  })
  return doc.body.innerHTML
}

async function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number) {
  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => {
      if (!blob) {
        reject(new Error('canvas.toBlob failed'))
        return
      }
      resolve(blob)
    }, type, quality)
  })
}

async function convertPdfToHtml(arrayBuffer: ArrayBuffer) {
  if (typeof pdfjsLib === 'undefined' || typeof pdfjsLib.getDocument !== 'function') {
    throw new Error('PDF 解析库未加载')
  }

  const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise
  const scale = 1.5
  const parts: string[] = []

  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
    loadingText.value = `正在渲染 PDF...（${pageNumber}/${pdf.numPages}）`
    await yieldToBrowser()

    const page = await pdf.getPage(pageNumber)
    const viewport = page.getViewport({ scale })
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas context 初始化失败')

    await page.render({ canvasContext: ctx, viewport }).promise
    const blob = await canvasToBlob(canvas, 'image/png')
    const blobUrl = trackBlobUrl(URL.createObjectURL(blob))
    blobUrlSizeMap.set(blobUrl, { width: canvas.width, height: canvas.height })

    parts.push(
      `<p><img src="${blobUrl}" width="${canvas.width}" height="${canvas.height}" style="max-width:100%;height:auto;" /></p>`
    )
  }

  return parts.join('')
}

function splitHtmlToChunks(html: string) {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const nodes = Array.from(doc.body.childNodes).filter(n => {
    if (n.nodeType === Node.TEXT_NODE) return (n.textContent || '').trim() !== ''
    return true
  })

  const chunks: string[] = []
  let current = ''

  const pushCurrent = () => {
    const trimmed = current.trim()
    if (trimmed) chunks.push(trimmed)
    current = ''
  }

  for (const node of nodes) {
    const piece =
      node.nodeType === Node.ELEMENT_NODE
        ? (node as Element).outerHTML
        : `<p>${(node.textContent || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`

    if (current.length + piece.length > CHUNK_TARGET_LENGTH) {
      pushCurrent()
    }
    current += piece
  }
  pushCurrent()

  if (chunks.length === 0) chunks.push(html)
  return chunks
}

async function renderHtmlToEditor(html: string) {
  const chunks = splitHtmlToChunks(html)
  await setEditorContentDeferred(chunks[0] || '')

  if (chunks.length <= 1) return

  const canInsert = typeof editorRef.value?.insertContent === 'function'
  if (!canInsert) return

  for (let inserted = 1; inserted < chunks.length; ) {
    loadingText.value = `正在补全内容...（${inserted}/${chunks.length}）`
    const end = Math.min(chunks.length, inserted + CHUNK_BATCH_COUNT)
    for (let i = inserted; i < end; i++) {
      const ok = await insertEditorContentDeferred(chunks[i]!)
      if (!ok) return
      inserted = i + 1
    }
    await runWhenBrowserIdle()
  }
}

// 等待Mammoth库加载
async function waitForMammoth() {
  console.log('⏳ 等待Mammoth库加载...')
  let attempts = 0
  while (typeof mammoth === 'undefined' && attempts < 50) {
    await new Promise(resolve => setTimeout(resolve, 100))
    attempts++
  }
  if (typeof mammoth !== 'undefined') {
    console.log('✅ Mammoth库已加载')
  } else {
    console.error('❌ Mammoth库加载超时')
  }
}

// 加载Word文档
async function loadDocument() {
  isLoading.value = true
  loadingText.value = '正在准备下载...'
  try {
    revokeCreatedBlobUrls()
    const url = 'https://dmxzxxx.tos-s3-cn-beijing.volces.com/materials/d9133df3-54c8-48e1-89cd-568c9f5a52e0.pdf'

    console.log('📥 开始下载文档:', url)
    loadingText.value = '正在下载文档...'

    // 下载Word文档
    const blob = await fetchBlobWithProgress(url, (loaded, total) => {
      if (typeof total === 'number' && total > 0) {
        const percent = Math.min(100, Math.round((loaded / total) * 100))
        loadingText.value = `正在下载文档... ${percent}%（${formatBytes(loaded)}/${formatBytes(total)}）`
      } else {
        loadingText.value = `正在下载文档...（${formatBytes(loaded)}）`
      }
    })

    const isPdf = /\.pdf(\?|#|$)/i.test(url)
    const file = new File([blob], isPdf ? 'document.pdf' : 'document.docx', {
      type: isPdf ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    })

    console.log('📄 文件下载完成，大小:', file.size, 'bytes')

    const arrayBuffer = await file.arrayBuffer()

    if (isPdf) {
      await waitForPdfjs()
      const html = await convertPdfToHtml(arrayBuffer)
      content.value = optimizeHtmlForEditor(html)
      loadingText.value = '正在渲染编辑器...'
      await renderHtmlToEditor(content.value)
      console.log('✅ PDF 转换成功')
      console.log('📝 HTML内容长度:', content.value)
      return
    }

    if (typeof mammoth === 'undefined') {
      console.error('❌ Mammoth库未加载')
      alert('Word文档解析库未加载，请稍后重试')
      return
    }

    console.log('🔄 开始转换Word文档...')
    loadingText.value = '正在解析 Word 文档...'
    console.log('mammoth.images:', mammoth.images)

    loadingText.value = '正在转换为 HTML...'
    const result = await mammoth.convertToHtml(
      { arrayBuffer },
      {
        convertImage: mammoth.images.imgElement(async function(element: any) {
          const rawBlob = await readImageAsBlob(element)
          const blob = await maybeDownscaleImageBlob(rawBlob)
          const blobUrl = trackBlobUrl(URL.createObjectURL(blob))
          await recordBlobUrlSize(blobUrl, blob)
          return { src: blobUrl }
        })
      },
    )

    if (result.messages && result.messages.length > 0) {
      console.warn('⚠️ 转换警告:', result.messages)
    }

    content.value = optimizeHtmlForEditor(result.value)
    loadingText.value = '正在渲染编辑器...'
    await renderHtmlToEditor(content.value)
    console.log('✅ Word文档转换成功')
    console.log('📝 HTML内容长度:', content.value)
  } catch (error: any) {
    console.error('❌ 加载文档失败:', error)
    alert('加载文档失败: ' + error.message)
    content.value = ''
  } finally {
    isLoading.value = false
  }
}

onMounted(async () => {
  // 重写localStorage.setItem，忽略编辑器的大文件存储
  const originalSetItem = localStorage.setItem.bind(localStorage)
  localStorage.setItem = function(key: string, value: string) {
    if (key.includes('umo-editor') && value.length > 1024 * 1024) {
      console.log('🚫 忽略大文件localStorage存储:', key, '大小:', (value.length / 1024 / 1024).toFixed(2), 'MB')
      return
    }
    try {
      originalSetItem(key, value)
    } catch (e) {
      console.warn('localStorage存储失败:', e)
    }
  }

  // 清除localStorage缓存
  try {
    localStorage.removeItem('umo-editor:default:document')
    console.log('🗑️ 已清除localStorage缓存')
  } catch (e) {
    console.warn('清除localStorage失败:', e)
  }

  await waitForMammoth()
  await loadDocument()
  console.log(editorRef)
})

onBeforeUnmount(() => {
  revokeCreatedBlobUrls()
})

const options = computed(() => ({
  locale: 'zh-CN',
  height: '100vh',
  toolbar: {
    showSaveLabel: true,
    defaultMode: 'ribbon',
  },
  page: {
    layouts: ['page']
  },
  document: {
    content: '',
    enableSpellcheck: false,
    enableMarkdown: true,
    parseOptions: {
      preserveWhitespace: 'full'
    }
  },
  autoSave: {
    enabled: false,
  },
  importWord: {
    maxSize: 100 * 1024 * 1024,
    options: {},
    useCustomMethod: false,
  },
}))
</script>

<template>
  <div class="editor-container">
    <div v-if="isLoading" class="loading-overlay">
      <div class="loading-panel">{{ loadingText }}</div>
    </div>
    <UmoEditor
      ref="editorRef"
      v-bind="options"
      @created="onEditorCreated"
      @content-error="onContentError"
    />
  </div>
</template>

<style scoped>
.editor-container {
  width: 100%;
  position: relative;
}

.loading-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(255, 255, 255, 0.75);
  backdrop-filter: blur(2px);
  z-index: 10;
  pointer-events: all;
}

.loading-panel {
  padding: 12px 16px;
  border-radius: 10px;
  background: rgba(0, 0, 0, 0.75);
  color: #fff;
  font-size: 14px;
}
</style>
