import { spawnSync } from 'node:child_process'

// Vercel Services expose the API at the same public origin (/api). Keep an
// externally configured VITE_API_URL if one was provided; otherwise use the
// same-origin mode on Vercel.
const env = {
  ...process.env,
  VITE_API_URL: process.env.VITE_API_URL || 'same-origin'
}

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const result = spawnSync(npm, ['run', 'build'], {
  stdio: 'inherit',
  env,
  shell: process.platform === 'win32'
})

process.exit(result.status ?? 1)
