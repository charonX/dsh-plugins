import { beforeEach, describe, expect, it, vi } from 'vitest'

const { execFileMock } = vi.hoisted(() => ({ execFileMock: vi.fn() }))

vi.mock('node:child_process', () => ({ execFile: execFileMock }))
vi.mock('node:os', () => ({ default: { platform: () => 'win32' } }))

import { WindowsWifiDriver } from '../src/wifi/windows.ts'

type ExecCallback = (error: Error | null, stdout?: string, stderr?: string) => void

function commandError(stderr: string): Error {
  return Object.assign(new Error('Command failed: powershell.exe'), { stderr })
}

describe('WindowsWifiDriver power toggle failure reporting', () => {
  beforeEach(() => {
    execFileMock.mockReset()
  })

  it('aggregates the WinRT, netsh, and NetAdapter reasons instead of surfacing CLIXML', async () => {
    const clixml = '#< CLIXML\r\n<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04"><S S="Error">WinRT Radio access denied: DeniedBySystem_x000D__x000A_</S></Objs>'
    const gbkDenied = Uint8Array.from([0xbe, 0xdc, 0xbe, 0xf8, 0xb7, 0xc3, 0xce, 0xca, 0xa1, 0xa3, 0x0a])

    execFileMock.mockImplementation((file: string, args: readonly string[], _options: unknown, callback: ExecCallback) => {
      const command = args.join(' ')
      if (command.includes('-EncodedCommand')) {
        callback(commandError(clixml))
      } else if (file === 'netsh') {
        callback(Object.assign(new Error('Command failed: netsh'), { stderr: gbkDenied }))
      } else if (command.includes('Disable-NetAdapter')) {
        callback(commandError('Disable-NetAdapter : Access is denied.'))
      } else if (command.includes('netsh.exe')) {
        callback(commandError('netsh failed'))
      } else {
        callback(new Error(`unexpected command: ${command}`))
      }
    })

    const driver = new WindowsWifiDriver()
    const error = await driver.setPower('WLAN', false).then(
      () => undefined,
      (err: unknown) => err as Error,
    )

    expect(error).toBeInstanceOf(Error)
    expect(error?.message).toContain('Unable to toggle Wi-Fi power on WLAN')
    expect(error?.message).toContain('WinRT radio: WinRT Radio access denied: DeniedBySystem')
    expect(error?.message).toContain('netsh interface: 拒绝访问。')
    expect(error?.message).toContain('Disable-NetAdapter: Disable-NetAdapter : Access is denied.')
    expect(error?.message).not.toContain('CLIXML')
  })
})
