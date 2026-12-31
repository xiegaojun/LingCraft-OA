/** ssh2@1.17.0 无内置类型声明，仅声明本仓库实际使用的 Client/Channel/SFTP 子集 */
declare module 'ssh2' {
  import type { EventEmitter } from 'node:events';
  import type { Duplex, Readable, Writable } from 'node:stream';

  export interface ConnectConfig {
    host?: string;
    port?: number;
    username?: string;
    password?: string;
    privateKey?: string | Buffer;
    passphrase?: string;
    agent?: string;
    readyTimeout?: number;
    keepaliveInterval?: number;
    keepaliveCountMax?: number;
    hostVerifier?: (key: Buffer, verify: (permitted: boolean) => void) => boolean | void;
  }

  export interface ClientChannel extends Duplex {
    stdin: Writable;
    stdout: Readable;
    stderr: Readable;
    on(
      event: 'close',
      listener: (code?: number | null, signal?: string, coreDumped?: boolean, desc?: string) => void,
    ): this;
    on(
      event: 'exit',
      listener: (code: number | null, signal?: string, coreDumped?: boolean, desc?: string) => void,
    ): this;
    on(event: 'error', listener: (err: Error) => void): this;
    on(event: string | symbol, listener: (...args: any[]) => void): this;
    once(
      event: 'close',
      listener: (code?: number | null, signal?: string, coreDumped?: boolean, desc?: string) => void,
    ): this;
    once(
      event: 'exit',
      listener: (code: number | null, signal?: string, coreDumped?: boolean, desc?: string) => void,
    ): this;
    once(event: 'error', listener: (err: Error) => void): this;
    once(event: string | symbol, listener: (...args: any[]) => void): this;
  }

  export interface SFTPStats {
    size?: number;
    mode?: number;
    [key: string]: unknown;
  }

  export interface SFTPWrapper extends EventEmitter {
    createWriteStream(
      path: string,
      options?: { flags?: string; mode?: number; start?: number; autoClose?: boolean; encoding?: string },
    ): Writable;
    stat(path: string, callback: (err: Error | undefined | null, stats: SFTPStats) => void): void;
    end(): void;
    destroy(): void;
  }

  export class Client extends EventEmitter {
    connect(config: ConnectConfig): this;
    end(): this;
    destroy(): this;
    exec(command: string, callback: (err: Error | undefined | null, channel: ClientChannel) => void): this;
    exec(
      command: string,
      options: Record<string, unknown>,
      callback: (err: Error | undefined | null, channel: ClientChannel) => void,
    ): this;
    sftp(callback: (err: Error | undefined | null, sftp: SFTPWrapper) => void): this;
  }
}
