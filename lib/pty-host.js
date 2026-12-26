/** ConPTY 的输出线程在部分 Windows 版本不会随会话退出。由短期子进程持有它。 */
import { pathToFileURL } from 'node:url'

let terminal
function stop() {
  try { terminal?.kill() } catch { /* exited */ }
}
if (process.send && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
const { spawn } = await import('node-pty')
process.on('disconnect', stop)
process.on('message', message => {
  if (message.cancel) return stop()
  if (terminal) return
  try {
    terminal = spawn(message.command, message.args, {
      env: process.env, cwd: process.cwd(), cols: 512, rows: 30, name: 'xterm',
    })
    terminal.onData(data => process.stdout.write(data))
    terminal.onExit(({ exitCode, signal }) => {
      process.stdout.write('', () => process.exit(signal ? 128 + signal : exitCode))
    })
  } catch (error) {
    process.send({ spawnError: error.code ?? 'PTY' }, () => process.exit(1))
  }
})
}
