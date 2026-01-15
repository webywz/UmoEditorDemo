import { ref } from 'vue'
import type { Ref } from 'vue'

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

type EditorInstance = {
  setContent?: (...args: any[]) => unknown
  insertContent?: (...args: any[]) => unknown
}

const CHUNK_TARGET_LENGTH = 60_000
const CHUNK_BATCH_COUNT = 6

export function useUmoDocumentLoader(editorRef: Ref<EditorInstance | undefined>) {
  const isLoading = ref(false)
  const loadingText = ref('正在加载...')

  const createdBlobUrls = new Set<string>()
  const blobUrlSizeMap = new Map<string, { width: number; height: number }>()

  let resolveEditorReady: (() => void) | null = null
  const editorReady = new Promise<void>(resolve => {
    resolveEditorReady = resolve
  })

  const onEditorCreated = () => {
    resolveEditorReady?.()
    resolveEditorReady = null
  }

  const onContentError = () => {
    isLoading.value = false
    loadingText.value = '内容解析失败'
  }

  const formatBytes = (bytes: number) => {
    const units = ['B', 'KB', 'MB', 'GB']
    let value = bytes
    let index = 0
    while (value >= 1024 && index < units.length - 1) {
      value /= 1024
      index++
    }
    return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`
  }

  const fetchBlobWithProgress = async (url: string, onProgress: (loaded: number, total?: number) => void) => {
    const response = await fetch(url)
    if (!response.ok) {
      throw new Error(`下载失败: ${response.status} ${response.statusText}`)
    }

    const totalHeader = response.headers.get('content-length')
    const total = totalHeader ? Number(totalHeader) : undefined
    const contentType = response.headers.get('content-type') || ''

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

    return new Blob(chunks as unknown as ArrayBuffer[], contentType ? { type: contentType } : undefined)
  }

  const createLimiter = (max: number) => {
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

  const yieldToBrowser = async () => {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  }

  const runWhenBrowserIdle = async () => {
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

  const setEditorContentDeferred = async (html: string) => {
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

  const insertEditorContentDeferred = async (html: string) => {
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

  const revokeCreatedBlobUrls = () => {
    for (const url of createdBlobUrls) {
      URL.revokeObjectURL(url)
    }
    createdBlobUrls.clear()
    blobUrlSizeMap.clear()
  }

  const trackBlobUrl = (url: string) => {
    createdBlobUrls.add(url)
    return url
  }

  const base64ToBlob = (base64: string, contentType: string) => {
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

  const readImageAsBlob = async (element: any): Promise<Blob> => {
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

  const getImageDimensionsFromBuffer = (buffer: ArrayBuffer) => {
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

  const getImageDimensionsFromBlob = async (blob: Blob) => {
    const slice = await blob.slice(0, 256 * 1024).arrayBuffer()
    const parsed = getImageDimensionsFromBuffer(slice)
    if (parsed) return parsed

    const bitmap = await createImageBitmap(blob).catch(() => null)
    if (!bitmap) return null
    const size = { width: bitmap.width, height: bitmap.height }
    bitmap.close()
    return size
  }

  const recordBlobUrlSize = async (blobUrl: string, blob: Blob) => {
    if (!blob.type.startsWith('image/')) return
    const size = await imageWorkLimiter.run(async () => {
      await yieldToBrowser()
      return await getImageDimensionsFromBlob(blob)
    })
    if (size) blobUrlSizeMap.set(blobUrl, size)
  }

  const optimizeHtmlForEditor = (html: string) => {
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

  const canvasToBlob = async (canvas: HTMLCanvasElement, type: string, quality?: number) => {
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

  const waitForPdfjs = async () => {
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

  const convertPdfToHtml = async (arrayBuffer: ArrayBuffer) => {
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
        `<p><img src="${blobUrl}" width="${canvas.width}" height="${canvas.height}" style="max-width:100%;height:auto;" /></p>`,
      )
    }

    return parts.join('')
  }

  const splitHtmlToChunks = (html: string) => {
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

  const renderHtmlToEditor = async (html: string) => {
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

  const waitForMammoth = async () => {
    let attempts = 0
    while (typeof mammoth === 'undefined' && attempts < 50) {
      await new Promise(resolve => setTimeout(resolve, 100))
      attempts++
    }
    if (typeof mammoth === 'undefined') {
      throw new Error('Word 文档解析库未加载')
    }
  }

  const loadFromUrl = async (url: string) => {
    isLoading.value = true
    loadingText.value = '正在准备下载...'

    try {
      revokeCreatedBlobUrls()

      loadingText.value = '正在下载文档...'
      const blob = await fetchBlobWithProgress(url, (loaded, total) => {
        if (typeof total === 'number' && total > 0) {
          const percent = Math.min(100, Math.round((loaded / total) * 100))
          loadingText.value = `正在下载文档... ${percent}%（${formatBytes(loaded)}/${formatBytes(total)}）`
        } else {
          loadingText.value = `正在下载文档...（${formatBytes(loaded)}）`
        }
      })

      const isPdf = /\.pdf(\?|#|$)/i.test(url) || blob.type === 'application/pdf'
      const file = new File([blob], isPdf ? 'document.pdf' : 'document.docx', {
        type: isPdf
          ? 'application/pdf'
          : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      })

      const arrayBuffer = await file.arrayBuffer()

      if (isPdf) {
        await waitForPdfjs()
        const html = optimizeHtmlForEditor(await convertPdfToHtml(arrayBuffer))
        loadingText.value = '正在渲染编辑器...'
        await renderHtmlToEditor(html)
        return
      }

      await waitForMammoth()
      loadingText.value = '正在解析 Word 文档...'

      loadingText.value = '正在转换为 HTML...'
      const result = await mammoth.convertToHtml(
        { arrayBuffer },
        {
          convertImage: mammoth.images.imgElement(async function (element: any) {
            const blob = await readImageAsBlob(element)
            const blobUrl = trackBlobUrl(URL.createObjectURL(blob))
            await recordBlobUrlSize(blobUrl, blob)
            return { src: blobUrl }
          }),
        },
      )

      const html = optimizeHtmlForEditor(result.value)
      loadingText.value = '正在渲染编辑器...'
      await renderHtmlToEditor(html)
    } catch (error: any) {
      loadingText.value = '加载失败'
      alert('加载文档失败: ' + (error?.message || String(error)))
    } finally {
      isLoading.value = false
    }
  }

  let uninstallLocalStorageGuards: (() => void) | null = null
  const installEditorLocalStorageGuards = () => {
    if (uninstallLocalStorageGuards) return uninstallLocalStorageGuards

    const originalSetItem = localStorage.setItem.bind(localStorage)
    localStorage.setItem = function (key: string, value: string) {
      if (key.includes('umo-editor') && value.length > 1024 * 1024) {
        return
      }
      try {
        originalSetItem(key, value)
      } catch {}
    }

    try {
      localStorage.removeItem('umo-editor:default:document')
    } catch {}

    uninstallLocalStorageGuards = () => {
      localStorage.setItem = originalSetItem
      uninstallLocalStorageGuards = null
    }

    return uninstallLocalStorageGuards
  }

  return {
    isLoading,
    loadingText,
    onEditorCreated,
    onContentError,
    loadFromUrl,
    dispose: revokeCreatedBlobUrls,
    installEditorLocalStorageGuards,
  }
}

