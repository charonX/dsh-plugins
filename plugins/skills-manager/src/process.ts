import { execFile } from 'node:child_process'

export interface ExecResult {
  readonly stdout: string
  readonly stderr: string
}

/**
 * Run one command without a shell and resolve its captured output.
 * @param command - executable name or absolute path.
 * @param args - argument array, passed verbatim.
 * @param options - optional working directory and timeout.
 * @returns the captured stdout and stderr.
 */
export function execFileAsync(
  command: string,
  args: readonly string[],
  options: { cwd?: string; timeout?: number } = {},
): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      [...args],
      {
        cwd: options.cwd,
        timeout: options.timeout,
        maxBuffer: 4 * 1024 * 1024,
        encoding: 'utf8',
      },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve({ stdout, stderr })
          return
        }
        Object.assign(error, { stdout, stderr })
        reject(error)
      },
    )
  })
}
