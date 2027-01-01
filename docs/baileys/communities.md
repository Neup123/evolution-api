# Communities

Community creation, membership, invitations, and settings.

## Metadata (`communityMetadata`)

Get a parent community name, description, participants, and settings. Use Group Metadata for regular groups.

`POST /baileys/communities/communityMetadata/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Parent community JID ending in @g.us. A regular group or subgroup JID is not accepted unless the operation explicitly says otherwise. |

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

## Create (`communityCreate`)

Create a WhatsApp community with a subject and description.

`POST /baileys/communities/communityCreate/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `subject` | yes | string |
| `body` | yes | string |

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

## Create Group (`communityCreateGroup`)

Create a group inside an existing community and add participants.

`POST /baileys/communities/communityCreateGroup/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `subject` | yes | string |
| `participants` | yes | Participant WhatsApp JIDs, each including the @s.whatsapp.net suffix. |
| `parentCommunityJid` | yes | Parent community JID ending in @g.us. A regular group or subgroup JID is not accepted unless the operation explicitly says otherwise. |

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

## Leave (`communityLeave`)

Execute the leave WhatsApp capability and return its typed result.

`POST /baileys/communities/communityLeave/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `id` | yes | string |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Update Subject (`communityUpdateSubject`)

Execute the update subject WhatsApp capability and return its typed result.

`POST /baileys/communities/communityUpdateSubject/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Parent community JID ending in @g.us. A regular group or subgroup JID is not accepted unless the operation explicitly says otherwise. |
| `subject` | yes | string |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Link Group (`communityLinkGroup`)

Execute the link group WhatsApp capability and return its typed result.

`POST /baileys/communities/communityLinkGroup/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `groupJid` | yes | string |
| `parentCommunityJid` | yes | Parent community JID ending in @g.us. A regular group or subgroup JID is not accepted unless the operation explicitly says otherwise. |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Unlink Group (`communityUnlinkGroup`)

Execute the unlink group WhatsApp capability and return its typed result.

`POST /baileys/communities/communityUnlinkGroup/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `groupJid` | yes | string |
| `parentCommunityJid` | yes | Parent community JID ending in @g.us. A regular group or subgroup JID is not accepted unless the operation explicitly says otherwise. |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Fetch Linked Groups (`communityFetchLinkedGroups`)

List groups linked to a community and enrich partial WhatsApp rows with cached full group metadata.

`POST /baileys/communities/communityFetchLinkedGroups/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Parent community JID ending in @g.us. A regular group or subgroup JID is not accepted unless the operation explicitly says otherwise. |

Response `result` structure:

```json
{
  "type": "object",
  "properties": {
    "communityJid": {
      "type": "string",
      "description": "string"
    },
    "isCommunity": {
      "type": "boolean",
      "description": "Whether the metadata represents a parent community."
    },
    "linkedGroups": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "description": "Stable identifier in the namespace implied by its surrounding object."
          },
          "subject": {
            "type": "string",
            "description": "Human-visible group, community, newsletter, or item title."
          },
          "creation": {
            "type": "number",
            "description": "Unix timestamp in seconds when the entity was created."
          },
          "owner": {
            "type": "string",
            "description": "Primary owner identifier returned by WhatsApp; it may be a LID."
          },
          "size": {
            "type": "number",
            "description": "Number of participants or returned items reported by WhatsApp."
          },
          "metadataComplete": {
            "type": "boolean",
            "description": "Whether Evolution successfully enriched the partial linked-group row with group metadata."
          }
        },
        "required": [
          "id",
          "subject",
          "creation",
          "owner",
          "size"
        ],
        "additionalProperties": false,
        "description": "LinkedGroup"
      },
      "description": "LinkedGroup[]"
    }
  },
  "required": [
    "communityJid",
    "isCommunity",
    "linkedGroups"
  ],
  "additionalProperties": false,
  "description": "CommunityLinkedGroups"
}
```

## Request Participants List (`communityRequestParticipantsList`)

List membership approval requests reported for a community. Group and subgroup join queues use the Group operation.

`POST /baileys/communities/communityRequestParticipantsList/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Parent community JID ending in @g.us. A regular group or subgroup JID is not accepted unless the operation explicitly says otherwise. |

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

## Request Participants Update (`communityRequestParticipantsUpdate`)

Execute the request participants update WhatsApp capability and return its typed result.

`POST /baileys/communities/communityRequestParticipantsUpdate/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Parent community JID ending in @g.us. A regular group or subgroup JID is not accepted unless the operation explicitly says otherwise. |
| `participants` | yes | Participant WhatsApp JIDs, each including the @s.whatsapp.net suffix. |
| `action` | yes | Action performed by Community Request Participants Update. |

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

## Participants Update (`communityParticipantsUpdate`)

Execute the participants update WhatsApp capability and return its typed result.

`POST /baileys/communities/communityParticipantsUpdate/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Parent community JID ending in @g.us. A regular group or subgroup JID is not accepted unless the operation explicitly says otherwise. |
| `participants` | yes | Participant WhatsApp JIDs, each including the @s.whatsapp.net suffix. |
| `action` | yes | Action performed by Community Participants Update. |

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

## Update Description (`communityUpdateDescription`)

Execute the update description WhatsApp capability and return its typed result.

`POST /baileys/communities/communityUpdateDescription/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Parent community JID ending in @g.us. A regular group or subgroup JID is not accepted unless the operation explicitly says otherwise. |
| `description` | no | string |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Invite Code (`communityInviteCode`)

Execute the invite code WhatsApp capability and return its typed result.

`POST /baileys/communities/communityInviteCode/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Parent community JID ending in @g.us. A regular group or subgroup JID is not accepted unless the operation explicitly says otherwise. |

Response `result` structure:

```json
{
  "type": "string",
  "description": "string"
}
```

## Revoke Invite (`communityRevokeInvite`)

Execute the revoke invite WhatsApp capability and return its typed result.

`POST /baileys/communities/communityRevokeInvite/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Parent community JID ending in @g.us. A regular group or subgroup JID is not accepted unless the operation explicitly says otherwise. |

Response `result` structure:

```json
{
  "type": "string",
  "description": "string"
}
```

## Accept Invite (`communityAcceptInvite`)

Execute the accept invite WhatsApp capability and return its typed result.

`POST /baileys/communities/communityAcceptInvite/{instanceName}`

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

## Revoke Invite V4 (`communityRevokeInviteV4`)

Execute the revoke invite v4 WhatsApp capability and return its typed result.

`POST /baileys/communities/communityRevokeInviteV4/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `communityJid` | yes | Parent community JID ending in @g.us. A regular group or subgroup JID is not accepted unless the operation explicitly says otherwise. |
| `invitedJid` | yes | string |

Response `result` structure:

```json
{
  "type": "boolean",
  "description": "boolean"
}
```

## Accept Invite V4 (`communityAcceptInviteV4`)

Execute the accept invite v4 WhatsApp capability and return its typed result.

`POST /baileys/communities/communityAcceptInviteV4/{instanceName}`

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

## Get Invite Info (`communityGetInviteInfo`)

Execute the get invite info WhatsApp capability and return its typed result.

`POST /baileys/communities/communityGetInviteInfo/{instanceName}`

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

## Toggle Ephemeral (`communityToggleEphemeral`)

Execute the toggle ephemeral WhatsApp capability and return its typed result.

`POST /baileys/communities/communityToggleEphemeral/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Parent community JID ending in @g.us. A regular group or subgroup JID is not accepted unless the operation explicitly says otherwise. |
| `ephemeralExpiration` | yes | number |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Setting Update (`communitySettingUpdate`)

Execute the setting update WhatsApp capability and return its typed result.

`POST /baileys/communities/communitySettingUpdate/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Parent community JID ending in @g.us. A regular group or subgroup JID is not accepted unless the operation explicitly says otherwise. |
| `setting` | yes | "announcement" \| "not_announcement" \| "locked" \| "unlocked" |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Member Add Mode (`communityMemberAddMode`)

Execute the member add mode WhatsApp capability and return its typed result.

`POST /baileys/communities/communityMemberAddMode/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Parent community JID ending in @g.us. A regular group or subgroup JID is not accepted unless the operation explicitly says otherwise. |
| `mode` | yes | "admin_add" \| "all_member_add" |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Join Approval Mode (`communityJoinApprovalMode`)

Execute the join approval mode WhatsApp capability and return its typed result.

`POST /baileys/communities/communityJoinApprovalMode/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | yes | Parent community JID ending in @g.us. A regular group or subgroup JID is not accepted unless the operation explicitly says otherwise. |
| `mode` | yes | "on" \| "off" |

Response `result` structure:

```json
{
  "description": "void"
}
```

## Fetch All Participating (`communityFetchAllParticipating`)

Execute the fetch all participating WhatsApp capability and return its typed result.

`POST /baileys/communities/communityFetchAllParticipating/{instanceName}`

Request body: `{}`.

Response `result` structure:

```json
{
  "type": "object",
  "additionalProperties": true,
  "description": "{ [jid: string]: GroupMetadata; }"
}
```

## Dedicated current community subgroup counts

This bounded instance-authorized administrator read reports actual counts only for a currently verified known community parent. It is not a directory, membership grant, roster or generic native method.

### Read verified current community subgroup count observations

`POST /baileys/communities/communitySubgroupCounts/{instanceName}`

Explicit existing instance-authorized JSON-only read for one already known exact canonical parentJid. No query options, caller hint, arbitrary child, invite link, cache selector, global directory or raw arguments. Prior actual parent/community and admitted current self administrator evidence (exact owner-scoped cache, at most one hour old) is a prerequisite, never a result or fallback. Fresh exact communityMetadata must prove that same parent and current nonpending admin/superadmin before and after the one native parent-scoped communitySubgroupCounts call, with same current socket/account/readiness generation/instance and observed owner identity; three native GETs share one bounded 60-second API wait, not proof late provider query cancellation. Outbound sendReady is independent. No broader lookup or membership inference if proof is absent. Only actual returned count rows (at most 100 unique canonical subgroup JIDs distinct from the parent, nonnegative safe integer counts including observed zero). The parentJid is exact current request context, not independent child membership/relationship proof; empty native count rows are not an exhaustive directory, overall zero or community total. No member/owner identities, names, flags, invite metadata, derived sums, hidden counts or partial fallback. No joining, role mutation, directory admission, send permission or automatic retry.

Request body:

```json
{
  "type": "object",
  "properties": {
    "parentJid": {
      "type": "string",
      "maxLength": 100,
      "pattern": "^[0-9]+(?:-[0-9]+)?@g\\.us$",
      "not": {
        "pattern": "\\s"
      },
      "description": "Exact already-authorized community parent group JID; no suffix inference, hint, invite code or child selection."
    }
  },
  "required": [
    "parentJid"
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
        "communitySubgroupCounts"
      ]
    },
    "result": {
      "type": "object",
      "properties": {
        "parentJid": {
          "type": "string",
          "maxLength": 100,
          "pattern": "^[0-9]+(?:-[0-9]+)?@g\\.us$",
          "not": {
            "pattern": "\\s"
          },
          "description": "Exact selected parent request context for the current authorized native read, not an independent provider membership assertion."
        },
        "counts": {
          "type": "array",
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true,
          "description": "Only the actual reported count rows for this query. An empty list, omitted groups or zero row count is not a complete directory or community-wide total.",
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
                "description": "Exact reported subgroup JID; not proof this account belongs to it."
              },
              "participantCount": {
                "type": "integer",
                "minimum": 0,
                "maximum": 9007199254740991,
                "description": "Actual reported row count including observed zero; no aggregate or inferred membership."
              }
            },
            "required": [
              "id",
              "participantCount"
            ],
            "additionalProperties": false
          }
        }
      },
      "required": [
        "parentJid",
        "counts"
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
