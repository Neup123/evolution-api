# Groups

Group creation, membership, invitations, and settings.

## Metadata (`groupMetadata`)

Get the subject, description, owner, participants, and settings of a group.

`POST /baileys/groups/groupMetadata/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | WhatsApp group JID ending in @g.us. |

Response `result` structure:

```json
{
  "type": "object",
  "properties": {
    "id": {
      "type": "string",
      "description": "Stable identifier in the namespace implied by its surrounding object."
    },
    "notify": {
      "type": "string",
      "description": "string"
    },
    "addressingMode": {
      "type": "string",
      "enum": [
        "pn",
        "lid"
      ],
      "description": "Identifier namespace WhatsApp expects for group addressing: pn or lid."
    },
    "owner": {
      "type": "string",
      "description": "Primary owner identifier returned by WhatsApp; it may be a LID."
    },
    "ownerPn": {
      "type": "string",
      "description": "Owner phone-number JID when WhatsApp exposes the LID-to-PN mapping."
    },
    "ownerUsername": {
      "type": "string",
      "description": "Owner username identifier when WhatsApp exposes one."
    },
    "owner_country_code": {
      "type": "string",
      "description": "string"
    },
    "subject": {
      "type": "string",
      "description": "Human-visible group, community, newsletter, or item title."
    },
    "subjectOwner": {
      "type": "string",
      "description": "Identifier of the account that last changed the subject."
    },
    "subjectOwnerPn": {
      "type": "string",
      "description": "string"
    },
    "subjectOwnerUsername": {
      "type": "string",
      "description": "string"
    },
    "subjectTime": {
      "type": "number",
      "description": "Unix timestamp in seconds when the subject was last changed."
    },
    "creation": {
      "type": "number",
      "description": "Unix timestamp in seconds when the entity was created."
    },
    "desc": {
      "type": "string",
      "description": "Human-visible description text."
    },
    "descOwner": {
      "type": "string",
      "description": "string"
    },
    "descOwnerPn": {
      "type": "string",
      "description": "string"
    },
    "descOwnerUsername": {
      "type": "string",
      "description": "string"
    },
    "descId": {
      "type": "string",
      "description": "WhatsApp identifier of the current description revision."
    },
    "descTime": {
      "type": "number",
      "description": "number"
    },
    "linkedParent": {
      "type": "string",
      "description": "Parent community JID when this group is a community subgroup."
    },
    "linkedParentSubject": {
      "type": "string",
      "description": "string"
    },
    "joinRequestPending": {
      "type": "boolean",
      "description": "boolean"
    },
    "restrict": {
      "type": "boolean",
      "description": "boolean"
    },
    "announce": {
      "type": "boolean",
      "description": "boolean"
    },
    "allowAdminReports": {
      "type": "boolean",
      "description": "boolean"
    },
    "memberAddMode": {
      "type": "boolean",
      "description": "boolean"
    },
    "memberLinkMode": {
      "type": "string",
      "enum": [
        "all_member_link",
        "admin_link"
      ],
      "description": "GroupMemberLinkMode"
    },
    "noFrequentlyForwarded": {
      "type": "boolean",
      "description": "boolean"
    },
    "allowNonAdminSubGroupCreation": {
      "type": "boolean",
      "description": "boolean"
    },
    "hiddenGroup": {
      "type": "boolean",
      "description": "boolean"
    },
    "groupSafetyCheck": {
      "type": "boolean",
      "description": "boolean"
    },
    "isGeneralChat": {
      "type": "boolean",
      "description": "boolean"
    },
    "autoAddDisabled": {
      "type": "boolean",
      "description": "boolean"
    },
    "growthLock": {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "description": "string"
        },
        "expiration": {
          "type": "number",
          "description": "number"
        }
      },
      "required": [
        "type",
        "expiration"
      ],
      "additionalProperties": false,
      "description": "{ type: string; expiration: number; }"
    },
    "restrictThreshold": {
      "type": "string",
      "description": "string"
    },
    "ephemeralTrigger": {
      "type": "number",
      "description": "number"
    },
    "propertyUpdateTime": {
      "type": "number",
      "description": "number"
    },
    "joinApprovalTrigger": {
      "type": "string",
      "description": "string"
    },
    "joinApprovalMode": {
      "type": "boolean",
      "description": "boolean"
    },
    "memberShareGroupHistoryMode": {
      "type": "string",
      "enum": [
        "admin_share",
        "all_member_share",
        "all_member_share_toggle_on"
      ],
      "description": "GroupMemberShareHistoryMode"
    },
    "suspended": {
      "type": "boolean",
      "description": "boolean"
    },
    "subgroupCount": {
      "type": "number",
      "description": "number"
    },
    "defaultJoinApproval": {
      "type": "boolean",
      "description": "boolean"
    },
    "missingParticipantIdentification": {
      "type": "boolean",
      "description": "boolean"
    },
    "groupJoinContext": {
      "type": "boolean",
      "description": "boolean"
    },
    "isCommunity": {
      "type": "boolean",
      "description": "Whether the metadata represents a parent community."
    },
    "isCommunityAnnounce": {
      "type": "boolean",
      "description": "Whether this is the default announcements group of a community."
    },
    "size": {
      "type": "number",
      "description": "Number of participants or returned items reported by WhatsApp."
    },
    "participants": {
      "type": "array",
      "items": {
        "description": "GroupParticipant"
      },
      "description": "Participant records. Identifier namespaces are explained in docs/baileys/identifiers.md."
    },
    "ephemeralDuration": {
      "type": "number",
      "description": "number"
    },
    "inviteCode": {
      "type": "string",
      "description": "string"
    },
    "author": {
      "type": "string",
      "description": "string"
    },
    "authorPn": {
      "type": "string",
      "description": "string"
    },
    "authorUsername": {
      "type": "string",
      "description": "string"
    }
  },
  "required": [
    "id",
    "owner",
    "subject",
    "participants"
  ],
  "additionalProperties": false,
  "description": "GroupMetadata"
}
```

## Create (`groupCreate`)

Create a WhatsApp group and add the supplied participants.

`POST /baileys/groups/groupCreate/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `subject` | yes | string |
| `participants` | yes | Participant WhatsApp JIDs, each including the @s.whatsapp.net suffix. |
| `options` | no | GroupCreateOptions |

Response `result` structure:

```json
{
  "type": "object",
  "properties": {
    "id": {
      "type": "string",
      "description": "Stable identifier in the namespace implied by its surrounding object."
    },
    "notify": {
      "type": "string",
      "description": "string"
    },
    "addressingMode": {
      "type": "string",
      "enum": [
        "pn",
        "lid"
      ],
      "description": "Identifier namespace WhatsApp expects for group addressing: pn or lid."
    },
    "owner": {
      "type": "string",
      "description": "Primary owner identifier returned by WhatsApp; it may be a LID."
    },
    "ownerPn": {
      "type": "string",
      "description": "Owner phone-number JID when WhatsApp exposes the LID-to-PN mapping."
    },
    "ownerUsername": {
      "type": "string",
      "description": "Owner username identifier when WhatsApp exposes one."
    },
    "owner_country_code": {
      "type": "string",
      "description": "string"
    },
    "subject": {
      "type": "string",
      "description": "Human-visible group, community, newsletter, or item title."
    },
    "subjectOwner": {
      "type": "string",
      "description": "Identifier of the account that last changed the subject."
    },
    "subjectOwnerPn": {
      "type": "string",
      "description": "string"
    },
    "subjectOwnerUsername": {
      "type": "string",
      "description": "string"
    },
    "subjectTime": {
      "type": "number",
      "description": "Unix timestamp in seconds when the subject was last changed."
    },
    "creation": {
      "type": "number",
      "description": "Unix timestamp in seconds when the entity was created."
    },
    "desc": {
      "type": "string",
      "description": "Human-visible description text."
    },
    "descOwner": {
      "type": "string",
      "description": "string"
    },
    "descOwnerPn": {
      "type": "string",
      "description": "string"
    },
    "descOwnerUsername": {
      "type": "string",
      "description": "string"
    },
    "descId": {
      "type": "string",
      "description": "WhatsApp identifier of the current description revision."
    },
    "descTime": {
      "type": "number",
      "description": "number"
    },
    "linkedParent": {
      "type": "string",
      "description": "Parent community JID when this group is a community subgroup."
    },
    "linkedParentSubject": {
      "type": "string",
      "description": "string"
    },
    "joinRequestPending": {
      "type": "boolean",
      "description": "boolean"
    },
    "restrict": {
      "type": "boolean",
      "description": "boolean"
    },
    "announce": {
      "type": "boolean",
      "description": "boolean"
    },
    "allowAdminReports": {
      "type": "boolean",
      "description": "boolean"
    },
    "memberAddMode": {
      "type": "boolean",
      "description": "boolean"
    },
    "memberLinkMode": {
      "type": "string",
      "enum": [
        "all_member_link",
        "admin_link"
      ],
      "description": "GroupMemberLinkMode"
    },
    "noFrequentlyForwarded": {
      "type": "boolean",
      "description": "boolean"
    },
    "allowNonAdminSubGroupCreation": {
      "type": "boolean",
      "description": "boolean"
    },
    "hiddenGroup": {
      "type": "boolean",
      "description": "boolean"
    },
    "groupSafetyCheck": {
      "type": "boolean",
      "description": "boolean"
    },
    "isGeneralChat": {
      "type": "boolean",
      "description": "boolean"
    },
    "autoAddDisabled": {
      "type": "boolean",
      "description": "boolean"
    },
    "growthLock": {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "description": "string"
        },
        "expiration": {
          "type": "number",
          "description": "number"
        }
      },
      "required": [
        "type",
        "expiration"
      ],
      "additionalProperties": false,
      "description": "{ type: string; expiration: number; }"
    },
    "restrictThreshold": {
      "type": "string",
      "description": "string"
    },
    "ephemeralTrigger": {
      "type": "number",
      "description": "number"
    },
    "propertyUpdateTime": {
      "type": "number",
      "description": "number"
    },
    "joinApprovalTrigger": {
      "type": "string",
      "description": "string"
    },
    "joinApprovalMode": {
      "type": "boolean",
      "description": "boolean"
    },
    "memberShareGroupHistoryMode": {
      "type": "string",
      "enum": [
        "admin_share",
        "all_member_share",
        "all_member_share_toggle_on"
      ],
      "description": "GroupMemberShareHistoryMode"
    },
    "suspended": {
      "type": "boolean",
      "description": "boolean"
    },
    "subgroupCount": {
      "type": "number",
      "description": "number"
    },
    "defaultJoinApproval": {
      "type": "boolean",
      "description": "boolean"
    },
    "missingParticipantIdentification": {
      "type": "boolean",
      "description": "boolean"
    },
    "groupJoinContext": {
      "type": "boolean",
      "description": "boolean"
    },
    "isCommunity": {
      "type": "boolean",
      "description": "Whether the metadata represents a parent community."
    },
    "isCommunityAnnounce": {
      "type": "boolean",
      "description": "Whether this is the default announcements group of a community."
    },
    "size": {
      "type": "number",
      "description": "Number of participants or returned items reported by WhatsApp."
    },
    "participants": {
      "type": "array",
      "items": {
        "description": "GroupParticipant"
      },
      "description": "Participant records. Identifier namespaces are explained in docs/baileys/identifiers.md."
    },
    "ephemeralDuration": {
      "type": "number",
      "description": "number"
    },
    "inviteCode": {
      "type": "string",
      "description": "string"
    },
    "author": {
      "type": "string",
      "description": "string"
    },
    "authorPn": {
      "type": "string",
      "description": "string"
    },
    "authorUsername": {
      "type": "string",
      "description": "string"
    }
  },
  "required": [
    "id",
    "owner",
    "subject",
    "participants"
  ],
  "additionalProperties": false,
  "description": "GroupMetadata"
}
```

## Leave (`groupLeave`)

Execute the leave WhatsApp capability and return its typed result.

`POST /baileys/groups/groupLeave/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `id` | yes | WhatsApp group JID ending in @g.us. |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Update Subject (`groupUpdateSubject`)

Execute the update subject WhatsApp capability and return its typed result.

`POST /baileys/groups/groupUpdateSubject/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | WhatsApp group JID ending in @g.us. |
| `subject` | yes | string |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Request Participants List (`groupRequestParticipantsList`)

List pending requests with the authoritative participant JID/LID used for moderation and the username used for display when WhatsApp supplies it.

`POST /baileys/groups/groupRequestParticipantsList/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | WhatsApp group JID ending in @g.us. |

Response `result` structure:

```json
{
  "type": "array",
  "items": {
    "type": "object",
    "additionalProperties": true,
    "description": "JoinRequest"
  },
  "description": "JoinRequest[]"
}
```

## Request Participants Update (`groupRequestParticipantsUpdate`)

Approve or reject pending group join requests.

`POST /baileys/groups/groupRequestParticipantsUpdate/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | WhatsApp group JID ending in @g.us. |
| `participants` | yes | Authoritative participant JIDs from the join-request list. Both @lid and @s.whatsapp.net identifiers are accepted; a phone number is not required when WhatsApp supplies an @lid. |
| `action` | yes | Action performed by Group Request Participants Update. |

Response `result` structure:

```json
{
  "type": "array",
  "items": {
    "type": "object",
    "properties": {
      "status": {
        "type": "string",
        "description": "WhatsApp operation, delivery, membership, catalog, or account state for this record."
      },
      "jid": {
        "type": "string",
        "description": "Full WhatsApp address including its @s.whatsapp.net, @lid, @g.us, or @newsletter suffix."
      }
    },
    "required": [
      "status",
      "jid"
    ],
    "additionalProperties": false,
    "description": "JoinRequestResult"
  },
  "description": "JoinRequestResult[]"
}
```

## Participants Update (`groupParticipantsUpdate`)

Add, remove, promote, demote, or modify group participants using PN or LID JIDs.

`POST /baileys/groups/groupParticipantsUpdate/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | WhatsApp group JID ending in @g.us. |
| `participants` | yes | Participant JIDs ending in @s.whatsapp.net or @lid; mapped to the group addressing mode. |
| `action` | yes | Action performed by Group Participants Update. |

Response `result` structure:

```json
{
  "type": "array",
  "items": {
    "type": "object",
    "properties": {
      "status": {
        "type": "string",
        "description": "WhatsApp operation, delivery, membership, catalog, or account state for this record."
      },
      "jid": {
        "type": "string",
        "description": "Full WhatsApp address including its @s.whatsapp.net, @lid, @g.us, or @newsletter suffix."
      },
      "phoneNumber": {
        "type": "string",
        "description": "Full PN JID ending in @s.whatsapp.net, despite the historical field name."
      },
      "addOutcome": {
        "type": "string",
        "enum": [
          "invite_required",
          "pending"
        ],
        "description": "\"invite_required\" | \"pending\""
      },
      "requestError": {
        "type": "string",
        "description": "string"
      },
      "content": {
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
    },
    "required": [
      "status",
      "jid",
      "content"
    ],
    "additionalProperties": false,
    "description": "ParticipantUpdateResult"
  },
  "description": "ParticipantUpdateResult[]"
}
```

## Update Description (`groupUpdateDescription`)

Execute the update description WhatsApp capability and return its typed result.

`POST /baileys/groups/groupUpdateDescription/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | WhatsApp group JID ending in @g.us. |
| `description` | no | string |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Invite Code (`groupInviteCode`)

Execute the invite code WhatsApp capability and return its typed result.

`POST /baileys/groups/groupInviteCode/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | WhatsApp group JID ending in @g.us. |

Response `result` structure:

```json
{
  "type": "string",
  "description": "string"
}
```

## Revoke Invite (`groupRevokeInvite`)

Execute the revoke invite WhatsApp capability and return its typed result.

`POST /baileys/groups/groupRevokeInvite/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | WhatsApp group JID ending in @g.us. |

Response `result` structure:

```json
{
  "type": "string",
  "description": "string"
}
```

## Accept Invite (`groupAcceptInvite`)

Execute the accept invite WhatsApp capability and return its typed result.

`POST /baileys/groups/groupAcceptInvite/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `code` | yes | Invite code only, without the chat.whatsapp.com URL prefix. |

Response `result` structure:

```json
{
  "type": "string",
  "description": "string"
}
```

## Revoke Invite V4 (`groupRevokeInviteV4`)

Execute the revoke invite v4 WhatsApp capability and return its typed result.

`POST /baileys/groups/groupRevokeInviteV4/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `groupJid` | yes | WhatsApp group JID ending in @g.us. |
| `invitedJid` | yes | string |

Response `result` structure:

```json
{
  "type": "boolean",
  "description": "boolean"
}
```

## Accept Invite V4 (`groupAcceptInviteV4`)

Execute the accept invite v4 WhatsApp capability and return its typed result.

`POST /baileys/groups/groupAcceptInviteV4/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `key` | yes | string \| WAMessageKey |
| `inviteMessage` | yes | IGroupInviteMessage |

Response `result` structure:

```json
{
  "type": "string",
  "description": "string"
}
```

## Get Invite Info (`groupGetInviteInfo`)

Execute the get invite info WhatsApp capability and return its typed result.

`POST /baileys/groups/groupGetInviteInfo/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `code` | yes | Invite code only, without the chat.whatsapp.com URL prefix. |

Response `result` structure:

```json
{
  "type": "object",
  "properties": {
    "id": {
      "type": "string",
      "description": "Stable identifier in the namespace implied by its surrounding object."
    },
    "notify": {
      "type": "string",
      "description": "string"
    },
    "addressingMode": {
      "type": "string",
      "enum": [
        "pn",
        "lid"
      ],
      "description": "Identifier namespace WhatsApp expects for group addressing: pn or lid."
    },
    "owner": {
      "type": "string",
      "description": "Primary owner identifier returned by WhatsApp; it may be a LID."
    },
    "ownerPn": {
      "type": "string",
      "description": "Owner phone-number JID when WhatsApp exposes the LID-to-PN mapping."
    },
    "ownerUsername": {
      "type": "string",
      "description": "Owner username identifier when WhatsApp exposes one."
    },
    "owner_country_code": {
      "type": "string",
      "description": "string"
    },
    "subject": {
      "type": "string",
      "description": "Human-visible group, community, newsletter, or item title."
    },
    "subjectOwner": {
      "type": "string",
      "description": "Identifier of the account that last changed the subject."
    },
    "subjectOwnerPn": {
      "type": "string",
      "description": "string"
    },
    "subjectOwnerUsername": {
      "type": "string",
      "description": "string"
    },
    "subjectTime": {
      "type": "number",
      "description": "Unix timestamp in seconds when the subject was last changed."
    },
    "creation": {
      "type": "number",
      "description": "Unix timestamp in seconds when the entity was created."
    },
    "desc": {
      "type": "string",
      "description": "Human-visible description text."
    },
    "descOwner": {
      "type": "string",
      "description": "string"
    },
    "descOwnerPn": {
      "type": "string",
      "description": "string"
    },
    "descOwnerUsername": {
      "type": "string",
      "description": "string"
    },
    "descId": {
      "type": "string",
      "description": "WhatsApp identifier of the current description revision."
    },
    "descTime": {
      "type": "number",
      "description": "number"
    },
    "linkedParent": {
      "type": "string",
      "description": "Parent community JID when this group is a community subgroup."
    },
    "linkedParentSubject": {
      "type": "string",
      "description": "string"
    },
    "joinRequestPending": {
      "type": "boolean",
      "description": "boolean"
    },
    "restrict": {
      "type": "boolean",
      "description": "boolean"
    },
    "announce": {
      "type": "boolean",
      "description": "boolean"
    },
    "allowAdminReports": {
      "type": "boolean",
      "description": "boolean"
    },
    "memberAddMode": {
      "type": "boolean",
      "description": "boolean"
    },
    "memberLinkMode": {
      "type": "string",
      "enum": [
        "all_member_link",
        "admin_link"
      ],
      "description": "GroupMemberLinkMode"
    },
    "noFrequentlyForwarded": {
      "type": "boolean",
      "description": "boolean"
    },
    "allowNonAdminSubGroupCreation": {
      "type": "boolean",
      "description": "boolean"
    },
    "hiddenGroup": {
      "type": "boolean",
      "description": "boolean"
    },
    "groupSafetyCheck": {
      "type": "boolean",
      "description": "boolean"
    },
    "isGeneralChat": {
      "type": "boolean",
      "description": "boolean"
    },
    "autoAddDisabled": {
      "type": "boolean",
      "description": "boolean"
    },
    "growthLock": {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "description": "string"
        },
        "expiration": {
          "type": "number",
          "description": "number"
        }
      },
      "required": [
        "type",
        "expiration"
      ],
      "additionalProperties": false,
      "description": "{ type: string; expiration: number; }"
    },
    "restrictThreshold": {
      "type": "string",
      "description": "string"
    },
    "ephemeralTrigger": {
      "type": "number",
      "description": "number"
    },
    "propertyUpdateTime": {
      "type": "number",
      "description": "number"
    },
    "joinApprovalTrigger": {
      "type": "string",
      "description": "string"
    },
    "joinApprovalMode": {
      "type": "boolean",
      "description": "boolean"
    },
    "memberShareGroupHistoryMode": {
      "type": "string",
      "enum": [
        "admin_share",
        "all_member_share",
        "all_member_share_toggle_on"
      ],
      "description": "GroupMemberShareHistoryMode"
    },
    "suspended": {
      "type": "boolean",
      "description": "boolean"
    },
    "subgroupCount": {
      "type": "number",
      "description": "number"
    },
    "defaultJoinApproval": {
      "type": "boolean",
      "description": "boolean"
    },
    "missingParticipantIdentification": {
      "type": "boolean",
      "description": "boolean"
    },
    "groupJoinContext": {
      "type": "boolean",
      "description": "boolean"
    },
    "isCommunity": {
      "type": "boolean",
      "description": "Whether the metadata represents a parent community."
    },
    "isCommunityAnnounce": {
      "type": "boolean",
      "description": "Whether this is the default announcements group of a community."
    },
    "size": {
      "type": "number",
      "description": "Number of participants or returned items reported by WhatsApp."
    },
    "participants": {
      "type": "array",
      "items": {
        "description": "GroupParticipant"
      },
      "description": "Participant records. Identifier namespaces are explained in docs/baileys/identifiers.md."
    },
    "ephemeralDuration": {
      "type": "number",
      "description": "number"
    },
    "inviteCode": {
      "type": "string",
      "description": "string"
    },
    "author": {
      "type": "string",
      "description": "string"
    },
    "authorPn": {
      "type": "string",
      "description": "string"
    },
    "authorUsername": {
      "type": "string",
      "description": "string"
    }
  },
  "required": [
    "id",
    "owner",
    "subject",
    "participants"
  ],
  "additionalProperties": false,
  "description": "GroupMetadata"
}
```

## Toggle Ephemeral (`groupToggleEphemeral`)

Execute the toggle ephemeral WhatsApp capability and return its typed result.

`POST /baileys/groups/groupToggleEphemeral/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | WhatsApp group JID ending in @g.us. |
| `ephemeralExpiration` | yes | number |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Setting Update (`groupSettingUpdate`)

Execute the setting update WhatsApp capability and return its typed result.

`POST /baileys/groups/groupSettingUpdate/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | WhatsApp group JID ending in @g.us. |
| `setting` | yes | "announcement" \| "not_announcement" \| "locked" \| "unlocked" |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Member Add Mode (`groupMemberAddMode`)

Execute the member add mode WhatsApp capability and return its typed result.

`POST /baileys/groups/groupMemberAddMode/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | WhatsApp group JID ending in @g.us. |
| `mode` | yes | "admin_add" \| "all_member_add" |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Join Approval Mode (`groupJoinApprovalMode`)

Execute the join approval mode WhatsApp capability and return its typed result.

`POST /baileys/groups/groupJoinApprovalMode/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | WhatsApp group JID ending in @g.us. |
| `mode` | yes | "on" \| "off" |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Fetch All Participating (`groupFetchAllParticipating`)

List every group and community in which the connected account participates, optionally omitting participant arrays.

`POST /baileys/groups/groupFetchAllParticipating/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `includeParticipants` | no | Include each group participant array. Set false for a compact response and fewer transferred fields. |

Response `result` structure:

```json
{
  "type": "object",
  "additionalProperties": true,
  "description": "{ [jid: string]: GroupMetadata; }"
}
```

## Dedicated bounded group metadata batch

This explicitly instance-authorized provider read uses a closed shared request/response contract and is not part of the generic native method registry.

### Read verified metadata for selected groups

`POST /baileys/groups/groupMetadataBatch/{instanceName}`

Explicit instance-authorized live provider read for 1–20 distinct exact full group JIDs. No query options, live/cache switch, global group listing, raw payload or participant output. Every requested group must have recent (at most one hour) verified membership evidence for this exact current connected owner before the batch is requested; only complete returned metadata with fresh self-membership proof may enter the minimized groups array. Missing, provider-error and truncated results remain separate, without guessed counts or partial membership claims. A positive size is included only from complete verified evidence, and unknown or native-default PN addressing mode is omitted. Each requested JID appears exactly once across groups, errors, truncated and missing, in request order within its category. Never infer ownership from matching digits in PN and LID. No local response or broader fallback; a successful request may naturally update the native provider cache/identity mappings. No sending, joining, membership change or delivery claim.

Request body:

```json
{
  "type": "object",
  "properties": {
    "jids": {
      "type": "array",
      "maxItems": 20,
      "items": {
        "type": "string",
        "maxLength": 100,
        "pattern": "^[0-9]+(?:-[0-9]+)?@g\\.us$",
        "not": {
          "pattern": "\\s"
        },
        "description": "Exact full WhatsApp group JID; no suffix inference or invite token."
      },
      "minItems": 1,
      "uniqueItems": true
    }
  },
  "required": [
    "jids"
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
        "groupMetadataBatch"
      ]
    },
    "result": {
      "type": "object",
      "properties": {
        "groups": {
          "type": "array",
          "maxItems": 20,
          "items": {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "maxLength": 100,
                "pattern": "^[0-9]+(?:-[0-9]+)?@g\\.us$",
                "not": {
                  "pattern": "\\s"
                },
                "description": "Exact full WhatsApp group JID; no suffix inference or invite token."
              },
              "subject": {
                "type": "string",
                "minLength": 1,
                "maxLength": 512,
                "pattern": "\\S",
                "not": {
                  "pattern": "[\\u0000-\\u001f\\u007f]"
                }
              },
              "size": {
                "type": "integer",
                "minimum": 1,
                "maximum": 9007199254740991
              },
              "announce": {
                "type": "boolean"
              },
              "restrict": {
                "type": "boolean"
              },
              "isCommunity": {
                "type": "boolean"
              },
              "isCommunityAnnounce": {
                "type": "boolean"
              },
              "joinApprovalMode": {
                "type": "boolean"
              },
              "addressingMode": {
                "enum": [
                  "lid"
                ]
              },
              "ephemeralDuration": {
                "type": "integer",
                "minimum": 0,
                "maximum": 9007199254740991
              }
            },
            "required": [
              "id"
            ],
            "additionalProperties": false
          }
        },
        "errors": {
          "type": "array",
          "maxItems": 20,
          "items": {
            "type": "object",
            "properties": {
              "jid": {
                "type": "string",
                "maxLength": 100,
                "pattern": "^[0-9]+(?:-[0-9]+)?@g\\.us$",
                "not": {
                  "pattern": "\\s"
                },
                "description": "Exact full WhatsApp group JID; no suffix inference or invite token."
              }
            },
            "required": [
              "jid"
            ],
            "additionalProperties": false
          }
        },
        "truncated": {
          "type": "array",
          "maxItems": 20,
          "items": {
            "type": "object",
            "properties": {
              "jid": {
                "type": "string",
                "maxLength": 100,
                "pattern": "^[0-9]+(?:-[0-9]+)?@g\\.us$",
                "not": {
                  "pattern": "\\s"
                },
                "description": "Exact full WhatsApp group JID; no suffix inference or invite token."
              }
            },
            "required": [
              "jid"
            ],
            "additionalProperties": false
          }
        },
        "missing": {
          "type": "array",
          "maxItems": 20,
          "items": {
            "type": "string",
            "maxLength": 100,
            "pattern": "^[0-9]+(?:-[0-9]+)?@g\\.us$",
            "not": {
              "pattern": "\\s"
            },
            "description": "Exact full WhatsApp group JID; no suffix inference or invite token."
          }
        }
      },
      "required": [
        "groups",
        "errors",
        "truncated",
        "missing"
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
