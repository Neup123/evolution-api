# Calls & messages

Messages, receipts, calls, media, and history.

## Send Message Ack (`sendMessageAck`)

Send or apply message ack using the connected WhatsApp account and return the server result.

`POST /baileys/messages/sendMessageAck/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `node` | yes | BinaryNode |
| `errorCode` | no | number |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Send Retry Request (`sendRetryRequest`)

Send or apply retry request using the connected WhatsApp account and return the server result.

`POST /baileys/messages/sendRetryRequest/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `node` | yes | BinaryNode |
| `forceIncludeKeys` | no | boolean |
| `statusSessionMode` | no | 0 \| 2 \| 1 \| 3 |
| `decodedStatusKind` | no | "personal" \| "group" \| "channel" |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Reject Call (`rejectCall`)

Remove or revoke reject call using the connected WhatsApp account and return the server result.

`POST /baileys/messages/rejectCall/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `callId` | yes | string |
| `callFrom` | yes | string |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Fetch Message History (`fetchMessageHistory`)

Request older messages for a chat from linked WhatsApp devices.

`POST /baileys/messages/fetchMessageHistory/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `count` | yes | number |
| `oldestMsgKey` | yes | WAMessageKey |
| `oldestMsgTimestamp` | yes | any |

Response `result` structure:

```json
{
  "type": "string",
  "description": "string"
}
```

## Request Placeholder Resend (`requestPlaceholderResend`)

Create or request request placeholder resend using the connected WhatsApp account and return the server result.

`POST /baileys/messages/requestPlaceholderResend/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `messageKey` | yes | WAMessageKey |
| `msgData` | no | Partial<WAMessage> |

Response `result` structure:

```json
{
  "type": "string",
  "description": "string"
}
```

## Issue Privacy Tokens (`issuePrivacyTokens`)

Send or apply privacy tokens using the connected WhatsApp account and return the server result.

`POST /baileys/messages/issuePrivacyTokens/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jids` | yes | string[] |
| `timestamp` | no | number |

Response `result` structure:

```json
{
  "type": "object",
  "properties": {
    "tag": {
      "type": "string",
      "description": "string"
    },
    "attrs": {
      "type": "object",
      "additionalProperties": true,
      "description": "{ [key: string]: string; }"
    },
    "content": {
      "anyOf": [
        {
          "type": "string",
          "description": "string"
        },
        {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": true,
            "description": "BinaryNode"
          },
          "description": "BinaryNode[]"
        },
        {
          "oneOf": [
            {
              "type": "string"
            },
            {
              "type": "object",
              "properties": {
                "$base64": {
                  "type": "string",
                  "format": "byte"
                }
              },
              "required": [
                "$base64"
              ],
              "additionalProperties": false
            }
          ],
          "description": "Uint8Array<ArrayBufferLike>"
        }
      ],
      "description": "string | BinaryNode[] | Uint8Array<ArrayBufferLike>"
    }
  },
  "required": [
    "tag",
    "attrs"
  ],
  "additionalProperties": false,
  "description": "BinaryNode"
}
```

## Relay Message (`relayMessage`)

Relay an already constructed protocol message to a WhatsApp JID.

`POST /baileys/messages/relayMessage/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Full WhatsApp JID, for example 15551234567@s.whatsapp.net or 120363000000000000@g.us. |
| `message` | yes | IMessage |
| `options` | yes | MessageRelayOptions |

Response `result` structure:

```json
{
  "type": "string",
  "description": "string"
}
```

## Send Receipt (`sendReceipt`)

Send a delivery, read, played, or other receipt for a message.

`POST /baileys/messages/sendReceipt/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Full WhatsApp JID, for example 15551234567@s.whatsapp.net or 120363000000000000@g.us. |
| `participant` | yes | Participant WhatsApp JIDs, each including the @s.whatsapp.net suffix. |
| `messageIds` | yes | string[] |
| `type` | yes | MessageReceiptType |
| `receiptClass` | no | "status" |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Send Receipts (`sendReceipts`)

Send the same receipt for multiple messages.

`POST /baileys/messages/sendReceipts/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `keys` | yes | WAMessageKey[] |
| `type` | yes | MessageReceiptType |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Read Messages (`readMessages`)

Mark one or more WhatsApp messages as read.

`POST /baileys/messages/readMessages/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `keys` | yes | WAMessageKey[] |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Refresh Media Conn (`refreshMediaConn`)

Execute the refresh media conn WhatsApp capability and return its typed result.

`POST /baileys/messages/refreshMediaConn/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `forceGet` | no | boolean |

Response `result` structure:

```json
{
  "type": "object",
  "properties": {
    "auth": {
      "type": "string",
      "description": "string"
    },
    "ttl": {
      "type": "number",
      "description": "number"
    },
    "hosts": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "hostname": {
            "type": "string",
            "description": "string"
          },
          "maxContentLengthBytes": {
            "type": "number",
            "description": "number"
          }
        },
        "required": [
          "hostname",
          "maxContentLengthBytes"
        ],
        "additionalProperties": false,
        "description": "{ hostname: string; maxContentLengthBytes: number; }"
      },
      "description": "{ hostname: string; maxContentLengthBytes: number; }[]"
    },
    "fetchDate": {
      "type": "object",
      "properties": {
        "toString": {
          "type": "object",
          "additionalProperties": true,
          "description": "() => string"
        },
        "toDateString": {
          "type": "object",
          "additionalProperties": true,
          "description": "() => string"
        },
        "toTimeString": {
          "type": "object",
          "additionalProperties": true,
          "description": "() => string"
        },
        "toLocaleString": {
          "type": "object",
          "additionalProperties": true,
          "description": "{ (): string; (locales?: string | string[], options?: DateTimeFormatOptions): string; (locales?: LocalesArgument, options?: DateTimeFormatOptions): string; }"
        },
        "toLocaleDateString": {
          "type": "object",
          "additionalProperties": true,
          "description": "{ (): string; (locales?: string | string[], options?: DateTimeFormatOptions): string; (locales?: LocalesArgument, options?: DateTimeFormatOptions): string; }"
        },
        "toLocaleTimeString": {
          "type": "object",
          "additionalProperties": true,
          "description": "{ (): string; (locales?: string | string[], options?: DateTimeFormatOptions): string; (locales?: LocalesArgument, options?: DateTimeFormatOptions): string; }"
        },
        "valueOf": {
          "type": "object",
          "additionalProperties": true,
          "description": "() => number"
        },
        "getTime": {
          "type": "object",
          "additionalProperties": true,
          "description": "() => number"
        },
        "getFullYear": {
          "type": "object",
          "additionalProperties": true,
          "description": "() => number"
        },
        "getUTCFullYear": {
          "type": "object",
          "additionalProperties": true,
          "description": "() => number"
        },
        "getMonth": {
          "type": "object",
          "additionalProperties": true,
          "description": "() => number"
        },
        "getUTCMonth": {
          "type": "object",
          "additionalProperties": true,
          "description": "() => number"
        },
        "getDate": {
          "type": "object",
          "additionalProperties": true,
          "description": "() => number"
        },
        "getUTCDate": {
          "type": "object",
          "additionalProperties": true,
          "description": "() => number"
        },
        "getDay": {
          "type": "object",
          "additionalProperties": true,
          "description": "() => number"
        },
        "getUTCDay": {
          "type": "object",
          "additionalProperties": true,
          "description": "() => number"
        },
        "getHours": {
          "type": "object",
          "additionalProperties": true,
          "description": "() => number"
        },
        "getUTCHours": {
          "type": "object",
          "additionalProperties": true,
          "description": "() => number"
        },
        "getMinutes": {
          "type": "object",
          "additionalProperties": true,
          "description": "() => number"
        },
        "getUTCMinutes": {
          "type": "object",
          "additionalProperties": true,
          "description": "() => number"
        },
        "getSeconds": {
          "type": "object",
          "additionalProperties": true,
          "description": "() => number"
        },
        "getUTCSeconds": {
          "type": "object",
          "additionalProperties": true,
          "description": "() => number"
        },
        "getMilliseconds": {
          "type": "object",
          "additionalProperties": true,
          "description": "() => number"
        },
        "getUTCMilliseconds": {
          "type": "object",
          "additionalProperties": true,
          "description": "() => number"
        },
        "getTimezoneOffset": {
          "type": "object",
          "additionalProperties": true,
          "description": "() => number"
        },
        "setTime": {
          "type": "object",
          "additionalProperties": true,
          "description": "(time: number) => number"
        },
        "setMilliseconds": {
          "type": "object",
          "additionalProperties": true,
          "description": "(ms: number) => number"
        },
        "setUTCMilliseconds": {
          "type": "object",
          "additionalProperties": true,
          "description": "(ms: number) => number"
        },
        "setSeconds": {
          "type": "object",
          "additionalProperties": true,
          "description": "(sec: number, ms?: number) => number"
        },
        "setUTCSeconds": {
          "type": "object",
          "additionalProperties": true,
          "description": "(sec: number, ms?: number) => number"
        },
        "setMinutes": {
          "type": "object",
          "additionalProperties": true,
          "description": "(min: number, sec?: number, ms?: number) => number"
        },
        "setUTCMinutes": {
          "type": "object",
          "additionalProperties": true,
          "description": "(min: number, sec?: number, ms?: number) => number"
        },
        "setHours": {
          "type": "object",
          "additionalProperties": true,
          "description": "(hours: number, min?: number, sec?: number, ms?: number) => number"
        },
        "setUTCHours": {
          "type": "object",
          "additionalProperties": true,
          "description": "(hours: number, min?: number, sec?: number, ms?: number) => number"
        },
        "setDate": {
          "type": "object",
          "additionalProperties": true,
          "description": "(date: number) => number"
        },
        "setUTCDate": {
          "type": "object",
          "additionalProperties": true,
          "description": "(date: number) => number"
        },
        "setMonth": {
          "type": "object",
          "additionalProperties": true,
          "description": "(month: number, date?: number) => number"
        },
        "setUTCMonth": {
          "type": "object",
          "additionalProperties": true,
          "description": "(month: number, date?: number) => number"
        },
        "setFullYear": {
          "type": "object",
          "additionalProperties": true,
          "description": "(year: number, month?: number, date?: number) => number"
        },
        "setUTCFullYear": {
          "type": "object",
          "additionalProperties": true,
          "description": "(year: number, month?: number, date?: number) => number"
        },
        "toUTCString": {
          "type": "object",
          "additionalProperties": true,
          "description": "() => string"
        },
        "toISOString": {
          "type": "object",
          "additionalProperties": true,
          "description": "() => string"
        },
        "toJSON": {
          "type": "object",
          "additionalProperties": true,
          "description": "(key?: any) => string"
        },
        "getVarDate": {
          "type": "object",
          "additionalProperties": true,
          "description": "() => VarDate"
        }
      },
      "required": [
        "toString",
        "toDateString",
        "toTimeString",
        "toLocaleString",
        "toLocaleDateString",
        "toLocaleTimeString",
        "valueOf",
        "getTime",
        "getFullYear",
        "getUTCFullYear",
        "getMonth",
        "getUTCMonth",
        "getDate",
        "getUTCDate",
        "getDay",
        "getUTCDay",
        "getHours",
        "getUTCHours",
        "getMinutes",
        "getUTCMinutes",
        "getSeconds",
        "getUTCSeconds",
        "getMilliseconds",
        "getUTCMilliseconds",
        "getTimezoneOffset",
        "setTime",
        "setMilliseconds",
        "setUTCMilliseconds",
        "setSeconds",
        "setUTCSeconds",
        "setMinutes",
        "setUTCMinutes",
        "setHours",
        "setUTCHours",
        "setDate",
        "setUTCDate",
        "setMonth",
        "setUTCMonth",
        "setFullYear",
        "setUTCFullYear",
        "toUTCString",
        "toISOString",
        "toJSON",
        "getVarDate"
      ],
      "additionalProperties": false,
      "description": "Date"
    }
  },
  "required": [
    "auth",
    "ttl",
    "hosts",
    "fetchDate"
  ],
  "additionalProperties": false,
  "description": "MediaConnInfo"
}
```

## Get Media Host (`getMediaHost`)

Retrieve media host using the connected WhatsApp account and return the server result.

`POST /baileys/messages/getMediaHost/{instanceName}`

Request body: `{}`.

Response `result` structure:

```json
{
  "type": "string",
  "description": "string"
}
```

## Fetch Privacy Settings (`fetchPrivacySettings`)

Get the connected account privacy settings.

`POST /baileys/messages/fetchPrivacySettings/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `force` | no | Bypass Baileys in-memory privacy state when true. Omit or false for its normal cached query behavior. |

Response `result` structure:

```json
{
  "type": "object",
  "additionalProperties": true,
  "description": "{ [setting: string]: string; }"
}
```

## Send Peer Data Operation Message (`sendPeerDataOperationMessage`)

Send or apply peer data operation message using the connected WhatsApp account and return the server result.

`POST /baileys/messages/sendPeerDataOperationMessage/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `pdoMessage` | yes | IPeerDataOperationRequestMessage |

Response `result` structure:

```json
{
  "type": "string",
  "description": "string"
}
```

## Update Member Label (`updateMemberLabel`)

Update member label using the connected WhatsApp account and return the server result.

`POST /baileys/messages/updateMemberLabel/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Full WhatsApp JID, for example 15551234567@s.whatsapp.net or 120363000000000000@g.us. |
| `memberLabel` | yes | string |

Response `result` structure:

```json
{
  "type": "string",
  "description": "string"
}
```

## Update Media Message (`updateMediaMessage`)

Re-upload or refresh media data for a message whose media is unavailable.

`POST /baileys/messages/updateMediaMessage/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `message` | yes | WAMessage |

Response `result` structure:

```json
{
  "description": "WAMessage"
}
```

## Send Message (`sendMessage`)

Send a Baileys message payload directly to a chat or group. Use replyButtons or interactive instead of raw buttonsMessage. Native scheduledTimestamp is not supported by Evolution. An @lid returned by this instance in a join-request record is authoritative and can be used without a phone-number mapping.

`POST /baileys/messages/sendMessage/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Full WhatsApp JID, for example 15551234567@s.whatsapp.net or 120363000000000000@g.us. |
| `content` | yes | AnyMessageContent |
| `options` | no | MiscMessageGenerationOptions |

Response `result` structure:

```json
{
  "description": "WAMessage"
}
```

## Dedicated archived-message evidence and receipts

These four instance-authorized routes use Evolution archive primary IDs and the shared runtime schema, not the generic native method registry.

### Read bounded interactive response evidence

`POST /baileys/messages/getInteractiveResponse/{instanceName}`

Read-only existing instance-authorized local archive lookup by exact Evolution Message.id, not WhatsApp key.id. No query/live switch, socket, raw message input, provider call, form answers, payment inference or outgoing action. Noninteractive or unsupported response is null.

Request body:

```json
{
  "type": "object",
  "properties": {
    "messageId": {
      "type": "string",
      "pattern": "^[A-Za-z0-9_-]{1,128}$",
      "description": "Exact Evolution archived Message.id, not the WhatsApp key.id."
    }
  },
  "required": [
    "messageId"
  ],
  "additionalProperties": false
}
```

Success response:

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": [
    "method",
    "result"
  ],
  "properties": {
    "method": {
      "const": "getInteractiveResponse"
    },
    "result": {
      "type": "object",
      "properties": {
        "messageId": {
          "type": "string",
          "pattern": "^[A-Za-z0-9_-]{1,128}$",
          "description": "Exact Evolution archived Message.id, not the WhatsApp key.id."
        },
        "response": {
          "oneOf": [
            {
              "type": "null"
            },
            {
              "type": "object",
              "properties": {
                "type": {
                  "enum": [
                    "buttons",
                    "template",
                    "list"
                  ]
                },
                "id": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 256,
                  "pattern": "\\S",
                  "not": {
                    "pattern": "[\\u0000-\\u001f\\u007f]"
                  }
                }
              },
              "required": [
                "type",
                "id"
              ],
              "additionalProperties": false
            },
            {
              "type": "object",
              "properties": {
                "type": {
                  "enum": [
                    "native_flow"
                  ]
                },
                "name": {
                  "enum": [
                    "quick_reply",
                    "single_select"
                  ]
                },
                "id": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 256,
                  "pattern": "\\S",
                  "not": {
                    "pattern": "[\\u0000-\\u001f\\u007f]"
                  }
                },
                "version": {
                  "type": "integer",
                  "minimum": 0,
                  "maximum": 9007199254740991
                }
              },
              "required": [
                "type",
                "name",
                "id"
              ],
              "additionalProperties": false
            },
            {
              "type": "object",
              "properties": {
                "type": {
                  "enum": [
                    "native_flow"
                  ]
                },
                "name": {
                  "enum": [
                    "form_message",
                    "galaxy_message"
                  ]
                },
                "version": {
                  "type": "integer",
                  "minimum": 0,
                  "maximum": 9007199254740991
                },
                "hasParsedResponse": {
                  "type": "boolean"
                }
              },
              "required": [
                "type",
                "name",
                "hasParsedResponse"
              ],
              "additionalProperties": false
            }
          ]
        },
        "parentMessageId": {
          "type": "string",
          "pattern": "^[A-Za-z0-9_-]{1,128}$",
          "not": {
            "pattern": "\\s"
          },
          "description": "Optional distinct outgoing archive primary row ID matched to the actual stored selected-choice quote in the same direct conversation (parent recorded no later than reply). Omission means unverified; not a native quote ID, choice membership, delivery, campaign outcome or current-account attribution."
        }
      },
      "required": [
        "messageId",
        "response"
      ],
      "additionalProperties": false,
      "if": {
        "required": [
          "parentMessageId"
        ]
      },
      "then": {
        "properties": {
          "response": {
            "type": "object",
            "required": [
              "id"
            ]
          }
        }
      }
    }
  }
}
```

### Read archived message identity and playback evidence

`POST /baileys/messages/getMessageEvidence/{instanceName}`

Read-only existing instance-authorized local archive lookup by exact Evolution Message.id. No query/live switch. Returns a bounded key with observed PN/LID/device fields and persisted playedAt when present; null is unknown. Does not infer native playedTimestamp or historical edit time, expose message bodies, or require a connected provider.

Request body:

```json
{
  "type": "object",
  "properties": {
    "messageId": {
      "type": "string",
      "pattern": "^[A-Za-z0-9_-]{1,128}$",
      "description": "Exact Evolution archived Message.id, not the WhatsApp key.id."
    }
  },
  "required": [
    "messageId"
  ],
  "additionalProperties": false
}
```

Success response:

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": [
    "method",
    "result"
  ],
  "properties": {
    "method": {
      "const": "getMessageEvidence"
    },
    "result": {
      "type": "object",
      "properties": {
        "messageId": {
          "type": "string",
          "pattern": "^[A-Za-z0-9_-]{1,128}$",
          "description": "Exact Evolution archived Message.id, not the WhatsApp key.id."
        },
        "key": {
          "type": "object",
          "properties": {
            "id": {
              "type": "string",
              "minLength": 1,
              "maxLength": 256,
              "pattern": "\\S",
              "not": {
                "pattern": "[\\u0000-\\u001f\\u007f]"
              }
            },
            "remoteJid": {
              "type": "string",
              "minLength": 1,
              "maxLength": 256,
              "pattern": "\\S",
              "not": {
                "pattern": "[\\u0000-\\u001f\\u007f]"
              }
            },
            "fromMe": {
              "type": "boolean"
            },
            "participant": {
              "type": "string",
              "minLength": 1,
              "maxLength": 256,
              "pattern": "\\S",
              "not": {
                "pattern": "[\\u0000-\\u001f\\u007f]"
              }
            },
            "remoteJidAlt": {
              "type": "string",
              "minLength": 1,
              "maxLength": 256,
              "pattern": "\\S",
              "not": {
                "pattern": "[\\u0000-\\u001f\\u007f]"
              }
            },
            "participantAlt": {
              "type": "string",
              "minLength": 1,
              "maxLength": 256,
              "pattern": "\\S",
              "not": {
                "pattern": "[\\u0000-\\u001f\\u007f]"
              }
            },
            "addressingMode": {
              "enum": [
                "pn",
                "lid"
              ]
            },
            "device": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            }
          },
          "required": [
            "id",
            "remoteJid",
            "fromMe"
          ],
          "additionalProperties": false
        },
        "playedAt": {
          "oneOf": [
            {
              "type": "string",
              "format": "date-time",
              "pattern": "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$"
            },
            {
              "type": "null"
            }
          ]
        },
        "status": {
          "enum": [
            "ERROR",
            "PENDING",
            "SERVER_ACK",
            "DELIVERY_ACK",
            "READ",
            "PLAYED",
            "FAILED",
            "EDITED",
            null
          ]
        },
        "archiveState": {
          "enum": [
            "PROVISIONAL",
            "SERVER_ACCEPTED",
            "AUTHORITATIVE",
            "DELIVERED",
            "READ",
            "PLAYED",
            "FAILED",
            null
          ]
        }
      },
      "required": [
        "messageId",
        "key",
        "playedAt",
        "status",
        "archiveState"
      ],
      "additionalProperties": false
    }
  }
}
```

### Mark one exact stored incoming message played

`POST /baileys/messages/markPlayed/{instanceName}`

Explicit existing instance-authorized receipt operation, no query parameters. Supply an exact archived incoming Message.id, with a matching persisted live notify proof from the current socket/account/readiness generation. History-only, imported, old-owner, restarted/reconnected or evicted-proof records are not eligible. No raw message key, inferred identity, or provider fallback. Group playback can be visible to others. Native completion with the same owner does not prove delivery, local status persistence or recipient playback. Do not retry an uncertain invocation automatically.

Request body:

```json
{
  "type": "object",
  "properties": {
    "messageId": {
      "type": "string",
      "pattern": "^[A-Za-z0-9_-]{1,128}$",
      "description": "Exact Evolution archived Message.id, not the WhatsApp key.id."
    }
  },
  "required": [
    "messageId"
  ],
  "additionalProperties": false
}
```

Success response:

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": [
    "method",
    "result"
  ],
  "properties": {
    "method": {
      "const": "markPlayed"
    },
    "result": {
      "type": "null"
    }
  }
}
```

### Mark exact stored incoming messages read

`POST /baileys/messages/readStoredMessages/{instanceName}`

Explicit existing instance-authorized receipt operation, no query parameters. All 1–100 unique archived incoming Message.id values must be valid in this instance and have matching persisted live notify proof from the current socket/account/readiness generation before one native invocation; no raw keys, and no partial target selection. Native provider execution is not an atomic delivery guarantee. History-only, imported, old-owner, restarted/reconnected or evicted-proof records are not eligible. Omit perChat (or false) to keep native privacy behavior. Explicit true requests chat-specific receipts, which may be group-visible even when global read receipts are off. Existing generic readMessages remains unchanged. Native completion does not certify external delivery or local status. No automatic retry of unknown outcomes.

Request body:

```json
{
  "type": "object",
  "properties": {
    "messageIds": {
      "type": "array",
      "minItems": 1,
      "maxItems": 100,
      "uniqueItems": true,
      "items": {
        "type": "string",
        "pattern": "^[A-Za-z0-9_-]{1,128}$",
        "description": "Exact Evolution archived Message.id, not the WhatsApp key.id."
      }
    },
    "perChat": {
      "type": "boolean",
      "description": "Explicit true may request chat-specific receipts, including group-visible read receipts. Omit to keep the native default."
    }
  },
  "required": [
    "messageIds"
  ],
  "additionalProperties": false
}
```

Success response:

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": [
    "method",
    "result"
  ],
  "properties": {
    "method": {
      "const": "readMessages"
    },
    "result": {
      "type": "null"
    }
  }
}
```

## Dedicated archived poll vote

Explicit instance-authorized submission to the one verified current incoming archived standard text poll; no generic native arguments.

### Submit a vote on one verified current stored incoming poll

`POST /baileys/messages/pollVoteStored/{instanceName}`

Explicit existing instance-authorized JSON-only mutation; no query options or raw native arguments. Use the exact Evolution archived Message.id primary row (not WhatsApp key.id) and 0–12 distinct exact option names. Empty selectedOptions explicitly requests removing the account’s previous vote. Only a verified standard incoming text V1/V3 poll with matching current live-notify observation and persisted original content is eligible. Direct LID, historical/import/old-owner or ambiguous parents, hidden/dynamic/quiz/image/disappearing polls are not admitted. Exact option list and original selectable count still apply. The selected PN/group and original author key come from the current verified parent; no caller recipient, key, alias, secret or option hash. Current account/socket/readiness scope, exact original parent and current group self/author membership must remain verified before common safety admission and final native submission. Native encryption uses only the internally verified archive secret, never caller input or a stale alternate-parent cache. Existing hard outbound safety, pacing and native gate remain in force. No queue, automatic retry, plaintext fallback or inferred local tally. A matched outgoing native submission ID is not a server ACK, delivery, confirmed vote/clear or recipient-app visibility claim.

Request body:

```json
{
  "type": "object",
  "properties": {
    "messageId": {
      "type": "string",
      "pattern": "^[A-Za-z0-9_-]{1,128}$",
      "not": {
        "pattern": "\\s"
      },
      "description": "Exact Evolution archived Message.id of a current eligible incoming poll, not a caller WhatsApp key."
    },
    "selectedOptions": {
      "type": "array",
      "minItems": 0,
      "maxItems": 12,
      "uniqueItems": true,
      "items": {
        "type": "string",
        "minLength": 1,
        "maxLength": 100,
        "pattern": "\\S",
        "not": {
          "pattern": "[\\u0000-\\u001f\\u007f]"
        }
      },
      "description": "Exact distinct option labels from the verified stored original. Explicit [] clears the vote; no omission or inferred answer."
    }
  },
  "required": [
    "messageId",
    "selectedOptions"
  ],
  "additionalProperties": false
}
```

Success response:

```json
{
  "type": "object",
  "properties": {
    "method": {
      "enum": [
        "pollVoteStored"
      ]
    },
    "result": {
      "type": "object",
      "properties": {
        "nativeMessageId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 100,
          "not": {
            "pattern": "[\\s\\u0000-\\u001f\\u007f]"
          },
          "description": "Actual matching native submitted vote key ID; not the stored original ID or a delivery receipt."
        },
        "submitted": {
          "type": "boolean",
          "enum": [
            true
          ]
        },
        "deliveryVerified": {
          "type": "boolean",
          "enum": [
            false
          ]
        }
      },
      "required": [
        "nativeMessageId",
        "submitted",
        "deliveryVerified"
      ],
      "additionalProperties": false
    }
  },
  "required": [
    "method",
    "result"
  ],
  "additionalProperties": false
}
```
