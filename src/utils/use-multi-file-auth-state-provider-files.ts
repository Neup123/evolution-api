/**
 * ┌──────────────────────────────────────────────────────────────────────────────┐
 * │ @author jrCleber                                                             │
 * │ @filename use-multi-file-auth-state-provider-files.ts                              │
 * │ Developed by: Cleber Wilson                                                  │
 * │ Creation date: May 31, 2024                                                 │
 * │ Contact: contato@codechat.dev                                                │
 * ├──────────────────────────────────────────────────────────────────────────────┤
 * │ @copyright © Cleber Wilson 2023. All rights reserved.                        │
 * │ Licensed under the Apache License, Version 2.0                               │
 * │                                                                              │
 * │  @license "https://github.com/code-chat-br/whatsapp-api/blob/main/LICENSE"   │
 * │                                                                              │
 * │ You may not use this file except in compliance with the License.             │
 * │ You may obtain a copy of the License at                                      │
 * │                                                                              │
 * │    http://www.apache.org/licenses/LICENSE-2.0                                │
 * │                                                                              │
 * │ Unless required by applicable law or agreed to in writing, software          │
 * │ distributed under the License is distributed on an "AS IS" BASIS,            │
 * │ WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.     │
 * │                                                                              │
 * │ See the License for the specific language governing permissions and          │
 * │ limitations under the License.                                               │
 * │                                                                              │
 * │ @type {AuthState}                                                            │
 * │ @function useMultiFileAuthStateRedisDb                                       │
 * │ @returns {Promise<AuthState>}                                                │
 * ├──────────────────────────────────────────────────────────────────────────────┤
 * │ @important                                                                   │
 * │ For any future changes to the code in this file, it is recommended to        │
 * │ contain, together with the modification, the information of the developer    │
 * │ who changed it and the date of modification.                                 │
 * └──────────────────────────────────────────────────────────────────────────────┘
 */

import { ProviderFiles } from '@api/provider/sessions';
import { Logger } from '@config/logger.config';
import { createIndexedProviderMessageSecretStore, MESSAGE_SECRET_CATEGORY } from '@utils/auth-message-secret-store';
import { boundedAuthOperations, requireValidCredentials, serializeAuthWrites } from '@utils/auth-state-durability';
import { AuthenticationCreds, AuthenticationState, BufferJSON, initAuthCreds, proto, SignalDataTypeMap } from 'baileys';

export type AuthState = {
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
  removeCreds: () => Promise<void>;
};

export class AuthStateProvider {
  constructor(private readonly providerFiles: ProviderFiles) {}

  private readonly logger = new Logger('AuthStateProvider');

  public async authStateProvider(instance: string): Promise<AuthState> {
    const [, error] = await this.providerFiles.create(instance);
    if (error) {
      throw new Error('Remote auth instance initialization failed');
    }

    const serialize = serializeAuthWrites();
    const readData = async (key: string) => {
      const [response, error] = await this.providerFiles.read(instance, key);
      if (response?.status === 404) return null;
      if (error || !response || response.status < 200 || response.status >= 300 || response.data == null) {
        throw new Error('Remote auth read failed');
      }
      try {
        const json = typeof response.data === 'string' ? response.data : JSON.stringify(response.data);
        return JSON.parse(json, BufferJSON.reviver);
      } catch {
        throw new Error('Remote auth decode failed');
      }
    };
    const writeData = async (data: any, key: string) => {
      const [response, error] = await this.providerFiles.write(instance, key, {
        data: JSON.stringify(data, BufferJSON.replacer),
      });
      if (error || !response || response.status < 200 || response.status >= 300)
        throw new Error('Remote auth write failed');
    };
    const removeData = async (key: string) => {
      const [response, error] = await this.providerFiles.delete(instance, key);
      if (response?.status === 404) return;
      if (error || !response || response.status < 200 || response.status >= 300)
        throw new Error('Remote auth delete failed');
    };
    const messageSecrets = createIndexedProviderMessageSecretStore({
      read: readData,
      write: (key, value) => writeData(value, key),
      remove: removeData,
    });

    const removeCreds = async () => {
      await serialize(async () => {
        const [response, error] = await this.providerFiles.removeSession(instance);
        if (
          response?.status !== 404 &&
          (error || !response || response.status < 200 || response.status >= 300)
        ) {
          throw new Error('Remote auth credential removal failed');
        }
        // Provider response bodies can contain auth material.
        this.logger.info({ action: 'remove.session', instance });
      });
    };

    const storedCreds = await readData('creds');
    const creds: AuthenticationCreds = storedCreds === null ? initAuthCreds() : requireValidCredentials(storedCreds);

    return {
      state: {
        creds,
        keys: {
          ...{ listIds: (type: string) => messageSecrets.listIds(type) },
          get: async (type, ids: string[]) => {
            // eslint-disable-next-line @typescript-eslint/ban-ts-comment
            // @ts-ignore
            const data: { [_: string]: SignalDataTypeMap[type] } = {};
            await boundedAuthOperations(
              ids.map((id) => async () => {
                let value =
                  String(type) === MESSAGE_SECRET_CATEGORY
                    ? await messageSecrets.get(id)
                    : await readData(`${type}-${id}`);
                if (type === 'app-state-sync-key' && value) {
                  value = proto.Message.AppStateSyncKeyData.create(value);
                }

                data[id] = value;
              }),
            );

            return data;
          },
          set: async (data: any) => {
            const tasks: Array<() => Promise<unknown>> = [];
            for (const category in data) {
              for (const id in data[category]) {
                const value = data[category][id];
                const key = `${category}-${id}`;
                tasks.push(() =>
                  category === MESSAGE_SECRET_CATEGORY
                    ? messageSecrets.set(id, value)
                    : value == null
                      ? removeData(key)
                      : writeData(value, key),
                );
              }
            }

            await boundedAuthOperations(tasks);
          },
        },
      },
      saveCreds: () => serialize(() => writeData(creds, 'creds')),

      removeCreds,
    };
  }
}

