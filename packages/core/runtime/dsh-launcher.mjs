// The IPC pipe ties this process group to the supervisor even if the daemon
// is killed. Never adopt or signal a PID recovered from a previous daemon.
import { spawn } from 'node:child_process'
import { once } from 'node:events'

let child, deadline
function stop() {
  if (!child) return process.exit(0)
  if (deadline) return
  deadline = setTimeout(() => process.kill(-process.pid, 'SIGKILL'), 4500)
  process.kill(-process.pid, 'SIGTERM')
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
process.on('disconnect', stop)
process.once('message', async ({ command, args, env }) => {
  child = spawn(command, args, { env, stdio: ['ignore', 'inherit', 'inherit'] })
  try {
    const [code] = await once(child, 'close')
    clearTimeout(deadline)
    process.exit(code ?? 1)
  } catch (err) {
    process.stderr.write('启动程序失败：' + (err.code || 'spawn') + '\n')
    process.exit(1)
  }
})
