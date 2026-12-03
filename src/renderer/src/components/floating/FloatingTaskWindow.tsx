import { useEffect, useState, type KeyboardEvent } from 'react'
import { BotAvatar } from '@/components/ui/Avatar'
import {
  FLOATING_TASKS_KEY,
  type FloatingTask,
  type FloatingTaskTarget
} from '@shared/floatingTasks'
import './FloatingTaskWindow.css'

function taskLabel(task: FloatingTask): string {
  const project = task.title?.trim()
  const bot = task.subtitle?.trim()
  if (project && bot && project !== bot) return `[${project}] ${bot}`
  return project || bot || '未命名任务'
}

function readTasks(): FloatingTask[] {
  try {
    const raw = localStorage.getItem(FLOATING_TASKS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is FloatingTask =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as FloatingTask).id === 'string' &&
        typeof (item as FloatingTask).title === 'string' &&
        ((item as FloatingTask).state === 'working' || (item as FloatingTask).state === 'completed')
    )
  } catch {
    return []
  }
}

export default function FloatingTaskWindow(): React.JSX.Element {
  const [tasks, setTasks] = useState<FloatingTask[]>(readTasks)
  useEffect(() => {
    const previousBody = document.body.style.background
    const previousHtml = document.documentElement.style.background
    const previousTitle = document.title
    document.title = 'BotArk 任务'
    document.body.style.background = 'transparent'
    document.documentElement.style.background = 'transparent'
    const refresh = (): void => setTasks(readTasks())
    const timer = window.setInterval(refresh, 600)
    window.addEventListener('storage', refresh)
    refresh()
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('storage', refresh)
      document.title = previousTitle
      document.body.style.background = previousBody
      document.documentElement.style.background = previousHtml
    }
  }, [])
  const working = tasks.filter((task) => task.state === 'working')
  const completed = tasks.filter((task) => task.state === 'completed')
  const focusMain = (): void => {
    void window.electron?.floating?.focusMain().catch(() => undefined)
  }
  const openTask = (task: FloatingTask): void => {
    const target: FloatingTaskTarget = {
      botId: task.botId,
      kind: task.kind,
      projectId: task.projectId,
      title: task.title
    }
    void window.electron?.floating?.focusMain(target).catch(() => undefined)
  }
  const handleTaskKey = (event: KeyboardEvent<HTMLDivElement>, task: FloatingTask): void => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    event.stopPropagation()
    openTask(task)
  }
  return (
    <div
      className="floating-task-window"
      role="button"
      tabIndex={0}
      onClick={focusMain}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') focusMain()
      }}
      title="点击回到 BotArk 工作区"
    >
      <header className="floating-task-header">
        <div>
          <div className="floating-task-kicker">BOTARK</div>
          <div className="floating-task-title">任务</div>
        </div>
        <div className="floating-task-counts">
          <span className="floating-task-count working">{working.length}</span>
          <span className="floating-task-count done">{completed.length}</span>
          <span className="floating-task-open" aria-hidden="true">↗</span>
        </div>
      </header>
      <div className="floating-task-scroll">
        {working.length > 0 && (
          <section className="floating-task-section">
            <div className="floating-task-section-title">进行中</div>
            {working.map((task) => (
              <div
                className="floating-task-item working"
                key={task.id}
                role="button"
                tabIndex={0}
                aria-label={`${taskLabel(task)}，${task.progress || '正在工作'}`}
                onClick={(event) => {
                  event.stopPropagation()
                  openTask(task)
                }}
                onKeyDown={(event) => handleTaskKey(event, task)}
              >
                <BotAvatar
                  emoji={task.emoji}
                  seed={task.botId || task.id}
                  avatar={task.avatar}
                  avatarShape={task.avatarShape}
                  avatarColor={task.avatarColor}
                  isWorking
                  size="sm"
                  className="floating-task-avatar floating-task-avatar-working"
                />
                <div className="floating-task-copy">
                  <div className="floating-task-name">{taskLabel(task)}</div>
                  <div className="floating-task-progress">{task.progress || '正在工作…'}</div>
                </div>
              </div>
            ))}
          </section>
        )}
        {completed.length > 0 && (
          <section className="floating-task-section">
            <div className="floating-task-section-title">已完成</div>
            {completed.map((task) => (
              <div
                className="floating-task-item completed"
                key={task.id}
                role="button"
                tabIndex={0}
                aria-label={`${taskLabel(task)}，已完成`}
                onClick={(event) => {
                  event.stopPropagation()
                  openTask(task)
                }}
                onKeyDown={(event) => handleTaskKey(event, task)}
              >
                <BotAvatar
                  emoji={task.emoji}
                  seed={task.botId || task.id}
                  avatar={task.avatar}
                  avatarShape={task.avatarShape}
                  avatarColor={task.avatarColor}
                  size="sm"
                  className="floating-task-avatar"
                />
                <div className="floating-task-copy">
                  <div className="floating-task-name">{taskLabel(task)}</div>
                  <div className="floating-task-sub">已完成</div>
                </div>
                <span className="floating-task-check" aria-hidden="true">✓</span>
              </div>
            ))}
          </section>
        )}
        {tasks.length === 0 && (
          <div className="floating-task-empty">
            <div className="floating-task-empty-mark">⌁</div>
            <div>暂无任务</div>
            <div className="floating-task-empty-sub">有进行中的任务时会显示在这里</div>
          </div>
        )}
      </div>
      <footer className="floating-task-footer">点击回到工作区</footer>
    </div>
  )
}
