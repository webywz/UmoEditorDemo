import express from 'express'
import cors from 'cors'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const app = express()
const PORT = 3000

// 中间件
app.use(cors())
app.use(express.json({ limit: '100mb' }))

// 文档存储目录
const DOCS_DIR = path.join(__dirname, 'documents')
if (!fs.existsSync(DOCS_DIR)) {
  fs.mkdirSync(DOCS_DIR)
}

// 获取文档
app.get('/api/documents/:id', (req, res) => {
  const docId = req.params.id
  const filePath = path.join(DOCS_DIR, `${docId}.json`)

  try {
    if (fs.existsSync(filePath)) {
      const content = fs.readFileSync(filePath, 'utf-8')
      const doc = JSON.parse(content)
      res.json({ content: doc.content })
      console.log(`✅ 文档加载成功: ${docId}`)
    } else {
      res.status(404).json({ error: 'Document not found' })
      console.log(`❌ 文档不存在: ${docId}`)
    }
  } catch (error) {
    console.error('读取文档失败:', error)
    res.status(500).json({ error: 'Failed to read document' })
  }
})

// 保存文档
app.post('/api/documents/:id', (req, res) => {
  const docId = req.params.id
  const { content } = req.body
  const filePath = path.join(DOCS_DIR, `${docId}.json`)

  try {
    const doc = {
      id: docId,
      content: content,
      updatedAt: new Date().toISOString()
    }
    fs.writeFileSync(filePath, JSON.stringify(doc, null, 2))
    res.json({ success: true, id: docId })
    console.log(`✅ 文档保存成功: ${docId}`)
  } catch (error) {
    console.error('保存文档失败:', error)
    res.status(500).json({ error: 'Failed to save document' })
  }
})

// 获取所有文档列表
app.get('/api/documents', (req, res) => {
  try {
    const files = fs.readdirSync(DOCS_DIR)
    const documents = files
      .filter(file => file.endsWith('.json'))
      .map(file => {
        const content = fs.readFileSync(path.join(DOCS_DIR, file), 'utf-8')
        const doc = JSON.parse(content)
        return {
          id: doc.id,
          updatedAt: doc.updatedAt
        }
      })
    res.json({ documents })
  } catch (error) {
    console.error('获取文档列表失败:', error)
    res.status(500).json({ error: 'Failed to list documents' })
  }
})

app.listen(PORT, () => {
  console.log(`🚀 后端服务已启动: http://localhost:${PORT}`)
  console.log(`📁 文档存储目录: ${DOCS_DIR}`)
})
