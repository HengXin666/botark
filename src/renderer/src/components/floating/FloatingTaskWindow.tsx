import { useEffect, useState } from 'react'
import { FLOATING_TASKS_KEY, type FloatingTask } from '@shared/floatingTasks'
import './FloatingTaskWindow.css'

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
              <div className="floating-task-item" key={task.id}>
                <span className="floating-task-dot working" />
                <div className="floating-task-copy">
                  <div className="floating-task-name">{task.title}</div>
                  <div className="floating-task-sub">{task.subtitle}</div>
                </div>
              </div>
            ))}
          </section>
        )}
        {completed.length > 0 && (
          <section className="floating-task-section">
            <div className="floating-task-section-title">已完成</div>
            {completed.map((task) => (
              <div className="floating-task-item" key={task.id}>
                <span className="floating-task-dot done">✓</span>
                <div className="floating-task-copy">
                  <div className="floating-task-name">{task.title}</div>
                  <div className="floating-task-sub">{task.subtitle}</div>
                </div>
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
