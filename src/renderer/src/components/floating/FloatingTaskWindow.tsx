import { useEffect, useState, type KeyboardEvent } from 'react'
import { BotAvatar } from '@/components/ui/Avatar'
import {
  formatAgo,
  parseFloatingTasks,
  FLOATING_WINDOW_TITLE,
  type FloatingTask,
  type FloatingTaskTarget
} from '@shared/floatingTasks'
import './FloatingTaskWindow.css'

const COMPLETED_SHOWN = 6
const CLOCK_TICK_MS = 30_000

function taskLabel(task: FloatingTask): string {
  const project = task.title?.trim()
  const bot = task.subtitle?.trim()
  if (project && bot && project !== bot) return `[${project}] ${bot}`
  return project || bot || '未命名任务'
}

function useFloatingTasks(): FloatingTask[] {
  const [tasks, setTasks] = useState<FloatingTask[]>([])
  useEffect(() => {
    const floating = window.electron?.floating
    if (!floating?.onTasks) return
    const unsubscribe = floating.onTasks((next) => setTasks(parseFloatingTasks(next)))
    void floating
      .tasksSnapshot()
      .then((initial) => setTasks(parseFloatingTasks(initial)))
      .catch(() => undefined)
    return unsubscribe
  }, [])
  return tasks
}

function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_TICK_MS)
    return () => window.clearInterval(timer)
  }, [])
  return now
}

function useTransparentShell(): void {
  useEffect(() => {
    const previousBody = document.body.style.background
    const previousHtml = document.documentElement.style.background
    const previousTitle = document.title
    document.title = FLOATING_WINDOW_TITLE
    document.body.style.background = 'transparent'
    document.documentElement.style.background = 'transparent'
    return () => {
      document.title = previousTitle
      document.body.style.background = previousBody
      document.documentElement.style.background = previousHtml
    }
  }, [])
}

function openTask(task: FloatingTask): void {
  const target: FloatingTaskTarget = {
    botId: task.botId,
    kind: task.kind,
    projectId: task.projectId,
    title: task.title
  }
  void window.electron?.floating?.focusMain(target).catch(() => undefined)
}

function focusMain(): void {
  void window.electron?.floating?.focusMain().catch(() => undefined)
}

function TaskRow({ task, now }: { task: FloatingTask; now: number }): React.JSX.Element {
  const working = task.state === 'working'
  const ago = formatAgo(task.at, now)
  const onKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    openTask(task)
  }
  return (
    <div
      className={`floating-task-item ${task.state}`}
      role="button"
      tabIndex={0}
      title="打开会话并聚焦输入框"
      aria-label={`${taskLabel(task)}，${working ? task.progress || '正在工作' : '已完成'}`}
      onClick={() => openTask(task)}
      onKeyDown={onKey}
    >
      <BotAvatar
        emoji={task.emoji}
        seed={task.botId || task.id}
        avatar={task.avatar}
        avatarShape={task.avatarShape}
        avatarColor={task.avatarColor}
        isWorking={working}
        size="sm"
        className={working ? 'floating-task-avatar floating-task-avatar-working' : 'floating-task-avatar'}
      />
      <div className="floating-task-copy">
        <div className="floating-task-name">{taskLabel(task)}</div>
        {working ? (
          <div className="floating-task-progress">{task.progress || '正在工作…'}</div>
        ) : (
          <div className="floating-task-sub">{ago ? `${ago}完成` : '已完成'}</div>
        )}
        {working && (task.subagents || ago) && (
          <div className="floating-task-meta">
            {task.subagents ? <span className="floating-task-chip">{task.subagents} 个子 Agent</span> : null}
            {ago ? <span>活动于 {ago}</span> : null}
          </div>
        )}
      </div>
      {!working && (
        <span className="floating-task-check" aria-hidden="true">
          ✓
        </span>
      )}
    </div>
  )
}

export default function FloatingTaskWindow(): React.JSX.Element {
  useTransparentShell()
  const tasks = useFloatingTasks()
  const now = useNow()
  const working = tasks.filter((task) => task.state === 'working')
  const completed = tasks.filter((task) => task.state === 'completed').slice(0, COMPLETED_SHOWN)
  return (
    <div className="floating-task-window">
      <header className="floating-task-header">
        <div>
          <div className="floating-task-kicker">BOTARK</div>
          <div className="floating-task-title">{working.length > 0 ? `${working.length} 个进行中` : '空闲'}</div>
        </div>
        <button type="button" className="floating-task-open" onClick={focusMain} title="打开工作区">
          ↗
        </button>
      </header>
      <div className="floating-task-scroll">
        {working.length > 0 && (
          <section className="floating-task-section">
            <div className="floating-task-section-title">进行中</div>
            {working.map((task) => (
              <TaskRow key={task.id} task={task} now={now} />
            ))}
          </section>
        )}
        {completed.length > 0 && (
          <section className="floating-task-section">
            <div className="floating-task-section-title">最近完成</div>
            {completed.map((task) => (
              <TaskRow key={task.id} task={task} now={now} />
            ))}
          </section>
        )}
        {tasks.length === 0 && (
          <div className="floating-task-empty">
            <div className="floating-task-empty-mark">⌁</div>
            <div>暂无任务</div>
            <div className="floating-task-empty-sub">Bot 开始工作时会实时显示在这里</div>
          </div>
        )}
      </div>
    </div>
  )
}
