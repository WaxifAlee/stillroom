import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

export function createStore(path) {
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS chats (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY, chatId TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      role TEXT NOT NULL, content TEXT NOT NULL, createdAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS by_chat ON messages (chatId, id);
    CREATE TABLE IF NOT EXISTS memories (
      id TEXT PRIMARY KEY, content TEXT NOT NULL UNIQUE COLLATE NOCASE, createdAt TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `)
  const chat = id => db.prepare('SELECT * FROM chats WHERE id = ?').get(id)
  const chats = () => db.prepare('SELECT * FROM chats ORDER BY updatedAt DESC, rowid DESC').all()
  const messages = id => db.prepare('SELECT * FROM messages WHERE chatId = ? ORDER BY id').all(id)
  const memories = () => db.prepare('SELECT * FROM memories ORDER BY rowid DESC').all()
  const memoryEnabled = () => db.prepare("SELECT value FROM settings WHERE key = 'memoryEnabled'").get()?.value !== 'false'
  const setMemoryEnabled = enabled => db.prepare("INSERT OR REPLACE INTO settings VALUES ('memoryEnabled', ?)").run(String(enabled))
  const theme = () => db.prepare("SELECT value FROM settings WHERE key = 'theme'").get()?.value === 'dark' ? 'dark' : 'light'
  const setTheme = value => db.prepare("INSERT OR REPLACE INTO settings VALUES ('theme', ?)").run(value)
  const memoryById = id => db.prepare('SELECT * FROM memories WHERE id = ?').get(id)
  const memoryByContent = content => db.prepare('SELECT * FROM memories WHERE content = ?').get(content)
  const touch = (id, now) => db.prepare('UPDATE chats SET updatedAt = ? WHERE id = ?').run(now, id)

  function addMessage(id, role, content, now = new Date().toISOString()) {
    const { lastInsertRowid } = db.prepare(
      'INSERT INTO messages (chatId, role, content, createdAt) VALUES (?, ?, ?, ?)'
    ).run(id, role, content, now)
    touch(id, now)
    return { id: Number(lastInsertRowid), chatId: id, role, content, createdAt: now }
  }

  function startTurn(existingId, text) {
    const id = existingId ?? randomUUID()
    const now = new Date().toISOString()
    db.exec('BEGIN')
    try {
      if (!existingId) {
        const words = text.replace(/\s+/g, ' ')
        const title = words.length > 54 ? words.slice(0, 51).trimEnd() + '…' : words
        db.prepare('INSERT INTO chats VALUES (?, ?, ?, ?)').run(id, title, now, now)
      }
      const user = addMessage(id, 'user', text, now)
      db.exec('COMMIT')
      return { chat: chat(id), user }
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  function addMemory(content) {
    db.prepare('INSERT OR IGNORE INTO memories VALUES (?, ?, ?)').run(randomUUID(), content, new Date().toISOString())
    return memoryByContent(content)
  }

  function editMemory(id, content) {
    const existing = memoryByContent(content)
    if (existing && existing.id !== id) return null
    db.prepare('UPDATE memories SET content = ? WHERE id = ?').run(content, id)
    return memoryById(id)
  }

  return {
    chat, chats, messages, memories, memoryById, memoryEnabled, setMemoryEnabled, theme, setTheme,
    startTurn, addMessage, addMemory, editMemory,
    renameChat: (id, title) => db.prepare('UPDATE chats SET title = ? WHERE id = ?').run(title, id),
    deleteChat: id => db.prepare('DELETE FROM chats WHERE id = ?').run(id),
    deleteMemory: id => db.prepare('DELETE FROM memories WHERE id = ?').run(id),
    close: () => db.close()
  }
}
