import { Injectable } from '@nestjs/common';
import { nodeKeySchema } from '@growboss/contracts';
import { randomBytes, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, open, readFile, unlink, rename } from 'node:fs/promises';
import { resolve } from 'node:path';
import { DomainError } from '../irrigation/domain/safety';

export interface CredentialRevocation {
  commit(): Promise<void>;
  rollback(): Promise<void>;
}

@Injectable()
export class NodeCredentialsService {
  readonly directory =
    process.env.NODE_CREDENTIALS_DIR ??
    resolve(__dirname, '../../../../../infrastructure/mosquitto/nodes');

  async create(nodeKey: string): Promise<string> {
    const name = nodeKeySchema.parse(nodeKey);
    const temporary = resolve(this.directory, `.${name}.${randomUUID()}.tmp`);
    const password = randomBytes(32).toString('base64url');
    try {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      const directory = await lstat(this.directory);
      if (!directory.isDirectory() || directory.isSymbolicLink())
        throw new Error('Invalid directory');
      const file = await open(temporary, 'wx', 0o600);
      try {
        await file.writeFile(`${password}\n`);
        await file.sync();
      } finally {
        await file.close();
      }
      // Linking is atomic and never overwrites another node's credentials.
      await link(temporary, resolve(this.directory, name));
      return password;
    } catch {
      throw new DomainError(
        'NODE_CREDENTIALS_UNAVAILABLE',
        'Private node credentials could not be stored.',
        503,
      );
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  }

  async read(nodeKey: string): Promise<string> {
    const path = resolve(this.directory, nodeKeySchema.parse(nodeKey));
    try {
      const metadata = await lstat(path);
      if (!metadata.isFile() || metadata.isSymbolicLink() || (metadata.mode & 0o077) !== 0)
        throw new Error('Invalid private file');
      const password = (await readFile(path, 'utf8')).trim();
      if (!/^[A-Za-z0-9_-]{16,256}$/.test(password)) throw new Error('Invalid credentials');
      return password;
    } catch {
      throw new DomainError(
        'NODE_NOT_MANAGED',
        'This node has no usable private credentials. Provision a new node instead.',
        409,
      );
    }
  }

  async revoke(nodeKey: string): Promise<CredentialRevocation | null> {
    const key = nodeKeySchema.parse(nodeKey);
    const path = resolve(this.directory, key);
    const quarantine = resolve(this.directory, `.${key}.revoked-${randomUUID()}`);
    try {
      const metadata = await lstat(path);
      if (!metadata.isFile() || metadata.isSymbolicLink() || (metadata.mode & 0o077) !== 0)
        throw new Error('Invalid private file');
      await rename(path, quarantine);
      return {
        commit: async () => {
          await unlink(quarantine);
        },
        rollback: async () => {
          // Never overwrite credentials concurrently installed by another operator.
          await link(quarantine, path);
          await unlink(quarantine);
        },
      };
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
      throw new DomainError(
        'NODE_CREDENTIALS_UNAVAILABLE',
        'Private node credentials could not be revoked safely.',
        503,
      );
    }
  }
}
