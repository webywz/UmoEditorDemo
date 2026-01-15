<script setup lang="ts">
import { ref, onMounted, computed, onBeforeUnmount } from 'vue'
import { UmoEditor } from '@umoteam/editor'
import { useUmoDocumentLoader } from '../composables/useUmoDocumentLoader'

const editorRef = ref()
const { isLoading, loadingText, onEditorCreated, onContentError, loadFromUrl, dispose, installEditorLocalStorageGuards } =
  useUmoDocumentLoader(editorRef)

const uninstallLocalStorageGuards = installEditorLocalStorageGuards()

function getDocumentUrlFromQuery() {
  const fromSearch = new URLSearchParams(window.location.search).get('url')
  if (fromSearch) return fromSearch

  const hash = window.location.hash
  const hashQueryIndex = hash.indexOf('?')
  if (hashQueryIndex === -1) return null

  const fromHash = new URLSearchParams(hash.slice(hashQueryIndex + 1)).get('url')
  return fromHash || null
}

function normalizeHttpUrl(input: string) {
  try {
    const parsed = new URL(input, window.location.origin)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.toString()
  } catch {
    return null
  }
}

onMounted(async () => {
  const defaultUrl = ''
  const queryUrl = getDocumentUrlFromQuery()
  const resolvedUrl = queryUrl ? normalizeHttpUrl(queryUrl) : null
  await loadFromUrl(resolvedUrl || defaultUrl)
})

onBeforeUnmount(() => {
  uninstallLocalStorageGuards()
  dispose()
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
