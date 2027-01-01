# Account & privacy

Account, presence, profile, privacy, contacts, labels, and quick replies.

## Create Call Link (`createCallLink`)

Create or request call link using the connected WhatsApp account and return the server result.

`POST /baileys/account/createCallLink/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `type` | yes | "audio" \| "video" |
| `event` | no | { startTime: number; } |
| `timeoutMs` | no | number |

Response `result` structure:

```json
{
  "type": "string",
  "description": "string"
}
```

## Get Bot List V2 (`getBotListV2`)

Retrieve bot list v2 using the connected WhatsApp account and return the server result.

`POST /baileys/account/getBotListV2/{instanceName}`

Request body: `{}`.

Response `result` structure:

```json
{
  "type": "array",
  "items": {
    "type": "object",
    "properties": {
      "jid": {
        "type": "string",
        "description": "Full WhatsApp address including its @s.whatsapp.net, @lid, @g.us, or @newsletter suffix."
      },
      "personaId": {
        "type": "string",
        "description": "string"
      }
    },
    "required": [
      "jid",
      "personaId"
    ],
    "additionalProperties": false,
    "description": "BotListInfo"
  },
  "description": "BotListInfo[]"
}
```

## Send Presence Update (`sendPresenceUpdate`)

Set account presence, such as available, unavailable, composing, or recording.

`POST /baileys/account/sendPresenceUpdate/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `type` | yes | WAPresence |
| `toJid` | no | Full WhatsApp JID, for example 15551234567@s.whatsapp.net or 120363000000000000@g.us. |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Presence Subscribe (`presenceSubscribe`)

Subscribe to live presence updates for a contact.

`POST /baileys/account/presenceSubscribe/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `toJid` | yes | Full WhatsApp JID, for example 15551234567@s.whatsapp.net or 120363000000000000@g.us. |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Fetch Blocklist (`fetchBlocklist`)

Get all WhatsApp accounts blocked by the connected account.

`POST /baileys/account/fetchBlocklist/{instanceName}`

Request body: `{}`.

Response `result` structure:

```json
{
  "type": "array",
  "items": {
    "type": "string",
    "description": "string"
  },
  "description": "string[]"
}
```

## Fetch Status (`fetchStatus`)

Retrieve status using the connected WhatsApp account and return the server result.

`POST /baileys/account/fetchStatus/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jids` | no | string[] |

Response `result` structure:

```json
{
  "type": [
    "array",
    "null"
  ],
  "items": {
    "type": "object",
    "properties": {
      "id": {
        "type": "string",
        "description": "Stable identifier in the namespace implied by its surrounding object."
      },
      "pn": {
        "type": "string",
        "description": "string"
      },
      "status": {
        "type": [
          "object",
          "null"
        ],
        "additionalProperties": false,
        "description": "Optional observed About record. Missing or null does not establish a visible status, audience, online state or expiry.",
        "properties": {
          "status": {
            "type": [
              "string",
              "null"
            ],
            "description": "About text; empty string or null when absent or hidden."
          },
          "setAt": {
            "type": "string",
            "format": "date-time",
            "description": "Native Date serialized to ISO. Unix epoch sentinel is not proof of an observed About update time."
          },
          "emoji": {
            "type": "string",
            "description": "Optional emoji actually returned by the provider."
          },
          "duration": {
            "type": "number",
            "exclusiveMinimum": 0,
            "description": "Reported duration in seconds after setAt; not seconds remaining or proof of expiry. Omitted if unknown or nonexpiring."
          }
        }
      }
    },
    "required": [
      "id"
    ],
    "additionalProperties": false,
    "description": "USyncQueryResultList"
  },
  "description": "Provider About-text results (not status posts or audience). Null means the provider returned no result. Existing local snapshots may omit newer optional fields."
}
```

## Fetch Disappearing Duration (`fetchDisappearingDuration`)

Retrieve disappearing duration using the connected WhatsApp account and return the server result.

`POST /baileys/account/fetchDisappearingDuration/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jids` | no | string[] |

Response `result` structure:

```json
{
  "type": "array",
  "items": {
    "type": "object",
    "properties": {
      "id": {
        "type": "string",
        "description": "Stable identifier in the namespace implied by its surrounding object."
      },
      "pn": {
        "type": "string",
        "description": "string"
      }
    },
    "required": [
      "id"
    ],
    "additionalProperties": false,
    "description": "USyncQueryResultList"
  },
  "description": "USyncQueryResultList[]"
}
```

## Update Profile Picture (`updateProfilePicture`)

Update profile picture using the connected WhatsApp account and return the server result.

`POST /baileys/account/updateProfilePicture/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Full WhatsApp JID, for example 15551234567@s.whatsapp.net or 120363000000000000@g.us. |
| `content` | yes | WAMediaUpload |
| `dimensions` | no | { width: number; height: number; } |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Remove Profile Picture (`removeProfilePicture`)

Remove or revoke profile picture using the connected WhatsApp account and return the server result.

`POST /baileys/account/removeProfilePicture/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Full WhatsApp JID, for example 15551234567@s.whatsapp.net or 120363000000000000@g.us. |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Update Profile Status (`updateProfileStatus`)

Update profile status using the connected WhatsApp account and return the server result.

`POST /baileys/account/updateProfileStatus/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `status` | yes | string |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Update Profile Name (`updateProfileName`)

Update profile name using the connected WhatsApp account and return the server result.

`POST /baileys/account/updateProfileName/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `name` | yes | string |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Update Block Status (`updateBlockStatus`)

Block or unblock a WhatsApp contact.

`POST /baileys/account/updateBlockStatus/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Full WhatsApp JID, for example 15551234567@s.whatsapp.net or 120363000000000000@g.us. |
| `action` | yes | Action performed by Update Block Status. |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Update Disable Link Previews Privacy (`updateDisableLinkPreviewsPrivacy`)

Update disable link previews privacy using the connected WhatsApp account and return the server result.

`POST /baileys/account/updateDisableLinkPreviewsPrivacy/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `isPreviewsDisabled` | yes | boolean |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Update Call Privacy (`updateCallPrivacy`)

Update call privacy using the connected WhatsApp account and return the server result.

`POST /baileys/account/updateCallPrivacy/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `value` | yes | WAPrivacyCallValue |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Update Messages Privacy (`updateMessagesPrivacy`)

Update messages privacy using the connected WhatsApp account and return the server result.

`POST /baileys/account/updateMessagesPrivacy/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `value` | yes | WAPrivacyMessagesValue |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Update Last Seen Privacy (`updateLastSeenPrivacy`)

Update last seen privacy using the connected WhatsApp account and return the server result.

`POST /baileys/account/updateLastSeenPrivacy/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `value` | yes | WAPrivacyValue |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Update Online Privacy (`updateOnlinePrivacy`)

Update online privacy using the connected WhatsApp account and return the server result.

`POST /baileys/account/updateOnlinePrivacy/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `value` | yes | WAPrivacyOnlineValue |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Update Profile Picture Privacy (`updateProfilePicturePrivacy`)

Update profile picture privacy using the connected WhatsApp account and return the server result.

`POST /baileys/account/updateProfilePicturePrivacy/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `value` | yes | WAPrivacyValue |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Update Status Privacy (`updateStatusPrivacy`)

Update status privacy using the connected WhatsApp account and return the server result.

`POST /baileys/account/updateStatusPrivacy/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `value` | yes | WAPrivacyValue |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Update Read Receipts Privacy (`updateReadReceiptsPrivacy`)

Update read receipts privacy using the connected WhatsApp account and return the server result.

`POST /baileys/account/updateReadReceiptsPrivacy/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `value` | yes | WAReadReceiptsValue |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Update Groups Add Privacy (`updateGroupsAddPrivacy`)

Update groups add privacy using the connected WhatsApp account and return the server result.

`POST /baileys/account/updateGroupsAddPrivacy/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `value` | yes | WAPrivacyGroupAddValue |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Update Default Disappearing Mode (`updateDefaultDisappearingMode`)

Update default disappearing mode using the connected WhatsApp account and return the server result.

`POST /baileys/account/updateDefaultDisappearingMode/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `duration` | yes | number |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Get Business Profile (`getBusinessProfile`)

Retrieve business profile using the connected WhatsApp account and return the server result.

`POST /baileys/account/getBusinessProfile/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Full WhatsApp JID, for example 15551234567@s.whatsapp.net or 120363000000000000@g.us. |

Response `result` structure:

```json
{
  "anyOf": [
    {
      "description": "void"
    },
    {
      "type": "object",
      "properties": {
        "categories": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "description": "Stable identifier in the namespace implied by its surrounding object."
              },
              "name": {
                "type": "string",
                "description": "Human-visible name returned by WhatsApp."
              }
            },
            "required": [
              "id",
              "name"
            ],
            "additionalProperties": false,
            "description": "{ id: string; name: string; }"
          },
          "description": "{ id: string; name: string; }[]"
        },
        "latitude": {
          "type": "number",
          "description": "number"
        },
        "longitude": {
          "type": "number",
          "description": "number"
        },
        "serviceAreas": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "areaDescription": {
                "type": "string",
                "description": "string"
              },
              "radius": {
                "type": "number",
                "description": "number"
              },
              "latitude": {
                "type": "number",
                "description": "number"
              },
              "longitude": {
                "type": "number",
                "description": "number"
              }
            },
            "required": [
              "areaDescription",
              "radius",
              "latitude",
              "longitude"
            ],
            "additionalProperties": false,
            "description": "BusinessServiceArea"
          },
          "description": "BusinessServiceArea[]"
        },
        "priceTier": {
          "type": "string",
          "description": "string"
        },
        "cartEnabled": {
          "type": "boolean",
          "description": "boolean"
        },
        "description": {
          "type": "string",
          "description": "string"
        },
        "email": {
          "type": "string",
          "description": "string"
        },
        "business_hours": {
          "type": "object",
          "properties": {
            "note": {
              "type": "string",
              "description": "string"
            },
            "timezone": {
              "type": "string",
              "description": "string"
            },
            "config": {
              "type": "array",
              "items": {
                "type": "object",
                "additionalProperties": true,
                "description": "WABusinessHoursConfig"
              },
              "description": "WABusinessHoursConfig[]"
            },
            "business_config": {
              "type": "array",
              "items": {
                "type": "object",
                "additionalProperties": true,
                "description": "WABusinessHoursConfig"
              },
              "description": "WABusinessHoursConfig[]"
            }
          },
          "additionalProperties": false,
          "description": "{ note?: string; timezone?: string; config?: WABusinessHoursConfig[]; business_config?: WABusinessHoursConfig[]; }"
        },
        "website": {
          "type": "array",
          "items": {
            "type": "string",
            "description": "string"
          },
          "description": "string[]"
        },
        "category": {
          "type": "string",
          "description": "string"
        },
        "wid": {
          "type": "string",
          "description": "string"
        },
        "address": {
          "type": "string",
          "description": "string"
        }
      },
      "required": [
        "description",
        "email",
        "business_hours",
        "website"
      ],
      "additionalProperties": false,
      "description": "WABusinessProfile"
    }
  ],
  "description": "void | WABusinessProfile"
}
```

## Resync App State (`resyncAppState`)

Update resync app state using the connected WhatsApp account and return the server result.

`POST /baileys/account/resyncAppState/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `collections` | yes | readonly ("critical_unblock_low" \| "regular_high" \| "regular_low" \| "critical_block" \| "regular")[] |
| `isInitialSync` | yes | boolean |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Chat Modify (`chatModify`)

Archive, unarchive, mute, pin, clear, or delete a chat.

`POST /baileys/account/chatModify/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `mod` | yes | ChatModification |
| `jid` | yes | Full WhatsApp JID, for example 15551234567@s.whatsapp.net or 120363000000000000@g.us. |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Clean Dirty Bits (`cleanDirtyBits`)

Remove or revoke dirty bits using the connected WhatsApp account and return the server result.

`POST /baileys/account/cleanDirtyBits/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `type` | yes | "account_sync" \| "groups" |
| `fromTimestamp` | no | string \| number |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Add Or Edit Contact (`addOrEditContact`)

Create or request or edit contact using the connected WhatsApp account and return the server result.

`POST /baileys/account/addOrEditContact/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Full WhatsApp JID, for example 15551234567@s.whatsapp.net or 120363000000000000@g.us. |
| `contact` | yes | IContactAction |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Remove Contact (`removeContact`)

Remove or revoke contact using the connected WhatsApp account and return the server result.

`POST /baileys/account/removeContact/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Full WhatsApp JID, for example 15551234567@s.whatsapp.net or 120363000000000000@g.us. |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Add Label (`addLabel`)

Create or request label using the connected WhatsApp account and return the server result.

`POST /baileys/account/addLabel/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Full WhatsApp JID, for example 15551234567@s.whatsapp.net or 120363000000000000@g.us. |
| `labels` | yes | LabelActionBody |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Add Chat Label (`addChatLabel`)

Create or request chat label using the connected WhatsApp account and return the server result.

`POST /baileys/account/addChatLabel/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Full WhatsApp JID, for example 15551234567@s.whatsapp.net or 120363000000000000@g.us. |
| `labelId` | yes | string |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Remove Chat Label (`removeChatLabel`)

Remove or revoke chat label using the connected WhatsApp account and return the server result.

`POST /baileys/account/removeChatLabel/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Full WhatsApp JID, for example 15551234567@s.whatsapp.net or 120363000000000000@g.us. |
| `labelId` | yes | string |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Add Message Label (`addMessageLabel`)

Create or request message label using the connected WhatsApp account and return the server result.

`POST /baileys/account/addMessageLabel/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Full WhatsApp JID, for example 15551234567@s.whatsapp.net or 120363000000000000@g.us. |
| `messageId` | yes | string |
| `labelId` | yes | string |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Remove Message Label (`removeMessageLabel`)

Remove or revoke message label using the connected WhatsApp account and return the server result.

`POST /baileys/account/removeMessageLabel/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Full WhatsApp JID, for example 15551234567@s.whatsapp.net or 120363000000000000@g.us. |
| `messageId` | yes | string |
| `labelId` | yes | string |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Star (`star`)

Update star using the connected WhatsApp account and return the server result.

`POST /baileys/account/star/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Full WhatsApp JID, for example 15551234567@s.whatsapp.net or 120363000000000000@g.us. |
| `messages` | yes | { id: string; fromMe?: boolean; }[] |
| `star` | yes | boolean |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Add Or Edit Quick Reply (`addOrEditQuickReply`)

Create or request or edit quick reply using the connected WhatsApp account and return the server result.

`POST /baileys/account/addOrEditQuickReply/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `quickReply` | yes | QuickReplyAction |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Remove Quick Reply (`removeQuickReply`)

Remove or revoke quick reply using the connected WhatsApp account and return the server result.

`POST /baileys/account/removeQuickReply/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `timestamp` | yes | string |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Fetch Account Reachout Timelock (`fetchAccountReachoutTimelock`)

Retrieve account reachout timelock using the connected WhatsApp account and return the server result.

`POST /baileys/account/fetchAccountReachoutTimelock/{instanceName}`

Request body: `{}`.

Response `result` structure:

```json
{
  "type": "object",
  "properties": {
    "isActive": {
      "type": "boolean",
      "description": "boolean"
    },
    "timeEnforcementEnds": {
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
    },
    "enforcementType": {
      "type": "string",
      "enum": [
        "BIZ_COMMERCE_VIOLATION_ALCOHOL",
        "BIZ_COMMERCE_VIOLATION_ADULT",
        "BIZ_COMMERCE_VIOLATION_ANIMALS",
        "BIZ_COMMERCE_VIOLATION_BODY_PARTS_FLUIDS",
        "BIZ_COMMERCE_VIOLATION_DATING",
        "BIZ_COMMERCE_VIOLATION_DIGITAL_SERVICES_PRODUCTS",
        "BIZ_COMMERCE_VIOLATION_DRUGS",
        "BIZ_COMMERCE_VIOLATION_DRUGS_ONLY_OTC",
        "BIZ_COMMERCE_VIOLATION_GAMBLING",
        "BIZ_COMMERCE_VIOLATION_HEALTHCARE",
        "BIZ_COMMERCE_VIOLATION_REAL_FAKE_CURRENCY",
        "BIZ_COMMERCE_VIOLATION_SUPPLEMENTS",
        "BIZ_COMMERCE_VIOLATION_TOBACCO",
        "BIZ_COMMERCE_VIOLATION_VIOLENT_CONTENT",
        "BIZ_COMMERCE_VIOLATION_WEAPONS",
        "BIZ_QUALITY",
        "DEFAULT",
        "WEB_COMPANION_ONLY"
      ],
      "description": "ReachoutTimelockEnforcementType"
    }
  },
  "additionalProperties": false,
  "description": "ReachoutTimelockState"
}
```

## Fetch New Chat Message Cap (`fetchNewChatMessageCap`)

Retrieve new chat message cap using the connected WhatsApp account and return the server result.

`POST /baileys/account/fetchNewChatMessageCap/{instanceName}`

Request body: `{}`.

Response `result` structure:

```json
{
  "type": "object",
  "properties": {
    "total_quota": {
      "type": "number",
      "description": "number"
    },
    "used_quota": {
      "type": "number",
      "description": "number"
    },
    "cycle_start_timestamp": {
      "type": "string",
      "description": "string"
    },
    "cycle_end_timestamp": {
      "type": "string",
      "description": "string"
    },
    "server_sent_timestamp": {
      "type": "string",
      "description": "string"
    },
    "ote_status": {
      "type": "string",
      "enum": [
        "NOT_ELIGIBLE",
        "ELIGIBLE",
        "ACTIVE_IN_CURRENT_CYCLE",
        "EXHAUSTED"
      ],
      "description": "NewChatMessageCappingOTEStatusType"
    },
    "mv_status": {
      "type": "string",
      "enum": [
        "NOT_ELIGIBLE",
        "NOT_ACTIVE",
        "ACTIVE",
        "ACTIVE_UPGRADE_AVAILABLE"
      ],
      "description": "NewChatMessageCappingMVStatusType"
    },
    "capping_status": {
      "type": "string",
      "enum": [
        "NONE",
        "FIRST_WARNING",
        "SECOND_WARNING",
        "CAPPED"
      ],
      "description": "NewChatMessageCappingStatusType"
    }
  },
  "additionalProperties": false,
  "description": "NewChatMessageCapInfo"
}
```

## Dedicated current-account self diagnostics

These two instance-authorized live reads use closed shared contracts and are not part of the generic native method registry. They expose observed facts only, never sending permission or an account-setting mutation.

### Read current account default disappearing timer

`POST /baileys/account/fetchDefaultDisappearingMode/{instanceName}`

Explicit existing instance-authorized one fresh current Baileys provider read, JSON body exactly {}, no query, JID, other owner, cache selector or raw arguments. Reports the actual parsed native default timer duration in seconds (observed zero is off) and actual provider setting timestamp in Unix seconds, both nonnegative safe integers; missing or invalid observations are not zero. No per-chat expiry, timer setter, remote privacy change or sender permission. Native read may update local account-settings credentials via its existing creds.update synchronization, even when a late result cannot be returned; no new credential disclosure or proof of its persistence. Exact current service/socket/account owner/generation/instance remain verified before and after the provider read. One bounded 60-second API wait is not proof the native query or existing local sync was canceled. Outbound sendReady is independent; no cache/fallback or automatic retry.

Request body:

```json
{
  "type": "object",
  "properties": {},
  "maxProperties": 0,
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
        "fetchDefaultDisappearingMode"
      ]
    },
    "result": {
      "type": "object",
      "properties": {
        "duration": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991,
          "description": "Actual reported default new-chat timer in seconds; observed 0 is off."
        },
        "timestamp": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991,
          "description": "Actual reported setting timestamp in Unix seconds; observed 0 is preserved."
        }
      },
      "required": [
        "duration",
        "timestamp"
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

### Read current account new-chat thread cap observations

`POST /baileys/account/fetchNewChatThreadCap/{instanceName}`

Explicit existing instance-authorized one fresh current Baileys INDIVIDUAL_NEW_CHAT_THREAD provider read, JSON body exactly {}, no query, JID, other owner, cache selector or raw arguments. Only actual optional signed safe integer total/used quota values, exact bounded decimal Unix-second timestamp strings and known provider status labels. At least one observed known fact is required; absent/null is unknown, malformed recognized evidence is unverified. Negative numbers and timestamp strings with leading zeroes are preserved, not reinterpreted. No private subscription/free-text fields, derived remaining/unlimited/eligibility/reset time, message-cap fallback, upgrade or quota mutation, recipient admission or override of independent hard safety. Exact current service/socket/account owner/generation/instance remain verified before and after the provider read. One bounded 60-second API wait is not proof a late native query was canceled. Outbound sendReady is independent; no cache/fallback or automatic retry.

Request body:

```json
{
  "type": "object",
  "properties": {},
  "maxProperties": 0,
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
        "fetchNewChatThreadCap"
      ]
    },
    "result": {
      "type": "object",
      "properties": {
        "total_quota": {
          "type": "integer",
          "minimum": -9007199254740991,
          "maximum": 9007199254740991,
          "description": "Actual reported thread quota; signed native value unchanged, not an inferred permission or remaining amount."
        },
        "used_quota": {
          "type": "integer",
          "minimum": -9007199254740991,
          "maximum": 9007199254740991,
          "description": "Actual reported thread usage; signed native value unchanged."
        },
        "cycle_start_timestamp": {
          "type": "string",
          "minLength": 1,
          "maxLength": 20,
          "pattern": "^[0-9]{1,20}$",
          "not": {
            "pattern": "\\s"
          },
          "description": "Exact observed decimal Unix seconds; no conversion or inferred timestamp."
        },
        "cycle_end_timestamp": {
          "type": "string",
          "minLength": 1,
          "maxLength": 20,
          "pattern": "^[0-9]{1,20}$",
          "not": {
            "pattern": "\\s"
          },
          "description": "Exact observed decimal Unix seconds; no conversion or inferred timestamp."
        },
        "server_sent_timestamp": {
          "type": "string",
          "minLength": 1,
          "maxLength": 20,
          "pattern": "^[0-9]{1,20}$",
          "not": {
            "pattern": "\\s"
          },
          "description": "Exact observed decimal Unix seconds; no conversion or inferred timestamp."
        },
        "capping_status": {
          "enum": [
            "NONE",
            "FIRST_WARNING",
            "SECOND_WARNING",
            "CAPPED"
          ],
          "description": "Observed known native status, not an independent authorization to start a chat."
        },
        "ote_status": {
          "enum": [
            "NOT_ELIGIBLE",
            "ELIGIBLE",
            "ACTIVE_IN_CURRENT_CYCLE",
            "EXHAUSTED"
          ],
          "description": "Observed known native OTE status; no derived eligibility."
        },
        "mv_status": {
          "enum": [
            "NOT_ELIGIBLE",
            "NOT_ACTIVE",
            "ACTIVE",
            "ACTIVE_UPGRADE_AVAILABLE"
          ],
          "description": "Observed known native MV status; no inferred upgrade or subscription."
        }
      },
      "minProperties": 1,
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

## Dedicated own privacy-exception observations

This bounded self-account read exposes exact observed parsed primary IDs for one category only. It is not a complete or active exception set, status-post audience or generic native method.

### Read bounded observed own privacy exception identifiers

`POST /baileys/account/fetchPrivacyExceptions/{instanceName}`

Explicit existing instance-authorized JSON-only current self-account read for category last, profile, status (About privacy, not status-post audience), or groupadd. No query options, other-account identity, contact probe, alias, raw native args or cache selector. Exact reviewed private patched native callable and actual selected same native logger at fatal or silent level are required; default error-level logger is deliberately unavailable, with no configuration change implicit in this draft. One bounded current-owner native method invocation; its existing LID-first/explicit-refusal PN fallback is guarded before each actual GET and after the reply. No automatic application retry or broad provider fallback. The guarded branch validates the actual privacy/list container and rejects explicit list name mismatch; category is still exact request context, not proof the setting is active. Only version-backed actual parsed primary IDs, max 100 unique canonical bare PN/LID IDs, no alias/username/mode, native revision value, counts, completeness or inferred active audience. Native parser can omit unrecognized raw rows; an allowed empty array is only no observed returned rows, never proof nobody is excluded. The guarded branch skips native identity learning (unlike ordinary native method), not a new webhook or provider-setting mutation. Exact current service/socket/account owner/generation/instance and actual logger/function remain verified; outbound sendReady independent. No privacy exception mutation, status-audience replacement, recipient resolution or send permission.

Request body:

```json
{
  "type": "object",
  "properties": {
    "category": {
      "enum": [
        "last",
        "profile",
        "status",
        "groupadd"
      ],
      "description": "Exact selected own-account privacy exception category; status is the About privacy setting, not the Story audience."
    }
  },
  "required": [
    "category"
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
        "fetchPrivacyExceptions"
      ]
    },
    "result": {
      "type": "object",
      "properties": {
        "category": {
          "enum": [
            "last",
            "profile",
            "status",
            "groupadd"
          ],
          "description": "Exact selected request context for the current authorized native read; not an independent provider assertion that the setting is active."
        },
        "observedExceptionIds": {
          "type": "array",
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true,
          "description": "Only exact parsed, version-backed observed primary exception IDs for this category. No alias, raw version, completeness or active-setting assertion; empty means no returned observed rows, not proof nobody is excluded.",
          "items": {
            "type": "string",
            "maxLength": 100,
            "pattern": "^(?:[1-9][0-9]{1,14}@s\\.whatsapp\\.net|[1-9][0-9]{0,79}@lid)$",
            "not": {
              "pattern": "\\s"
            },
            "description": "Exact observed standard PN or LID primary JID; no suffix inference, device or hosted address."
          }
        }
      },
      "required": [
        "category",
        "observedExceptionIds"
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

## Dedicated current local status-mute observations

This bounded instance-authorized local observation read reports latest recorded native status-mute event arrivals in the verified current scope only. It is not a provider getter, complete remote mute list, setter, webhook event or generic native method.

### Read bounded current local status-mute observations

`POST /baileys/account/getObservedStatusMutes/{instanceName}`

Explicit existing instance-authorized JSON-only local observation read, required empty object, no query, target JID, other account or raw arguments. Returns at most 100 latest distinct exact primary canonical bare PN/LID/group IDs with the literal muted boolean actually observed at the physical current native status-mute.update event entry. No provider getter/query, setter, identity lookup, alias reconstruction, timestamp, cache fallback or persistence. The native event can reflect initial app-state synchronization and ignores REMOVE mutations; the result is latest recorded local arrival per retained ID, not server chronology, authoritative current remote setting or a complete mute list. An empty array means no retained observations in this verified current scope only, never no muted statuses or inferred false. Eviction or scope reset leaves prior observations unknown. Requires exact current selected Baileys instance/socket/account owner/generation and observed self identity; missing scope is unavailable. Outbound sendReady independent. No new webhook event, subscription, privacy audience resolution, send permission or delivery claim.

Request body:

```json
{
  "type": "object",
  "properties": {},
  "maxProperties": 0,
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
        "getObservedStatusMutes"
      ]
    },
    "result": {
      "type": "object",
      "properties": {
        "observations": {
          "type": "array",
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true,
          "description": "Bounded retained actual native event observations for the current local owner scope. Empty means no recorded observations, not no muted statuses; omitted or evicted posters are unknown.",
          "items": {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "maxLength": 100,
                "pattern": "^(?:[1-9][0-9]{1,14}@s\\.whatsapp\\.net|[1-9][0-9]{0,79}@lid|[0-9]+(?:-[0-9]+)?@g\\.us)$",
                "not": {
                  "pattern": "\\s"
                },
                "description": "Exact observed primary person or group poster JID; no alias inference or normalization."
              },
              "muted": {
                "type": "boolean",
                "description": "Literal mute value received in an actual native event; not a current authoritative remote setting."
              }
            },
            "required": [
              "id",
              "muted"
            ],
            "additionalProperties": false
          }
        }
      },
      "required": [
        "observations"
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
