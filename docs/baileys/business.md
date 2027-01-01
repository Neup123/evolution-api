# Business & catalog

Business profiles, catalogs, collections, and products.

## Get Order Details (`getOrderDetails`)

Retrieve order details using the connected WhatsApp account and return the server result.

`POST /baileys/business/getOrderDetails/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `orderId` | yes | string |
| `tokenBase64` | yes | string |

Response `result` structure:

```json
{
  "type": "object",
  "properties": {
    "createdAt": {
      "type": "number",
      "description": "number"
    },
    "price": {
      "type": "object",
      "properties": {
        "currency": {
          "type": "string",
          "description": "Currency code supplied by the catalog."
        },
        "subtotal": {
          "type": "number",
          "description": "number"
        },
        "total": {
          "type": "number",
          "description": "number"
        }
      },
      "required": [
        "currency",
        "total"
      ],
      "additionalProperties": false,
      "description": "Product or order price in the smallest unit defined by the currency contract."
    },
    "products": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "description": "Stable identifier in the namespace implied by its surrounding object."
          },
          "properties": {
            "type": "array",
            "items": {
              "type": "object",
              "additionalProperties": true,
              "description": "ProductVariantProperty"
            },
            "description": "ProductVariantProperty[]"
          },
          "thumbnailId": {
            "type": "string",
            "description": "string"
          },
          "imageUrl": {
            "type": "string",
            "description": "string"
          },
          "name": {
            "type": "string",
            "description": "Human-visible name returned by WhatsApp."
          },
          "quantity": {
            "type": "number",
            "description": "number"
          },
          "currency": {
            "type": "string",
            "description": "Currency code supplied by the catalog."
          },
          "price": {
            "type": "number",
            "description": "Product or order price in the smallest unit defined by the currency contract."
          }
        },
        "required": [
          "id",
          "imageUrl",
          "name",
          "quantity",
          "currency",
          "price"
        ],
        "additionalProperties": false,
        "description": "OrderProduct"
      },
      "description": "Catalog product records returned for this page."
    }
  },
  "required": [
    "price",
    "products"
  ],
  "additionalProperties": false,
  "description": "OrderDetails"
}
```

## Get Catalog (`getCatalog`)

Get products from a WhatsApp Business catalog owner. Omit jid or supply the connected account PN/LID for owner management; other business owners use the public catalog query. Each product includes all images.

`POST /baileys/business/getCatalog/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `options` | yes | Catalog query: optional business owner PN or LID JID, positive page size, and opaque cursor. Omit jid for the connected account. |

Response `result` structure:

```json
{
  "type": "object",
  "properties": {
    "products": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "name": {
            "type": "string",
            "minLength": 1
          },
          "description": {
            "type": "string"
          },
          "price": {
            "type": "number",
            "description": "Optional raw price. Omit together with currency for a no-price product."
          },
          "currency": {
            "type": "string",
            "minLength": 1,
            "description": "Optional currency, required only when price is supplied."
          },
          "retailerId": {
            "type": "string"
          },
          "url": {
            "type": "string"
          },
          "isHidden": {
            "type": [
              "boolean",
              "null"
            ],
            "description": "Visibility returned by the provider; null if not reported."
          },
          "id": {
            "type": "string"
          },
          "hasPrice": {
            "type": "boolean",
            "description": "Whether the provider returned a price and currency. If false, omit both when updating."
          },
          "imageUrls": {
            "type": "object",
            "additionalProperties": {
              "type": "string"
            },
            "description": "Legacy first-image URLs."
          },
          "images": {
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "id": {
                  "type": [
                    "string",
                    "null"
                  ]
                },
                "original": {
                  "type": "string"
                },
                "requested": {
                  "type": "string"
                }
              },
              "required": [
                "original",
                "requested"
              ],
              "additionalProperties": false
            },
            "description": "All product images, in server order."
          },
          "reviewStatus": {
            "type": "object",
            "additionalProperties": {
              "type": "string"
            }
          },
          "availability": {
            "type": "string"
          }
        },
        "additionalProperties": true,
        "description": "Product"
      },
      "description": "Catalog product records returned for this page."
    },
    "nextPageCursor": {
      "type": "string",
      "description": "Opaque cursor for requesting the next catalog page; null means no next page."
    }
  },
  "required": [
    "products",
    "nextPageCursor"
  ],
  "additionalProperties": false,
  "description": "{ products: Product[]; nextPageCursor: string; }"
}
```

## Get Collections (`getCollections`)

Get the named product collections of a WhatsApp Business catalog owner. These are catalog collections, not chat groups.

`POST /baileys/business/getCollections/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `jid` | no | Optional WhatsApp Business catalog owner PN JID ending in @s.whatsapp.net. Omit it for the connected account. |
| `limit` | no | Maximum items WhatsApp should return for this request. |

Response `result` structure:

```json
{
  "type": "object",
  "properties": {
    "collections": {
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
          },
          "products": {
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "name": {
                  "type": "string",
                  "minLength": 1
                },
                "description": {
                  "type": "string"
                },
                "price": {
                  "type": "number",
                  "description": "Optional raw price. Omit together with currency for a no-price product."
                },
                "currency": {
                  "type": "string",
                  "minLength": 1,
                  "description": "Optional currency, required only when price is supplied."
                },
                "retailerId": {
                  "type": "string"
                },
                "url": {
                  "type": "string"
                },
                "isHidden": {
                  "type": [
                    "boolean",
                    "null"
                  ],
                  "description": "Visibility returned by the provider; null if not reported."
                },
                "id": {
                  "type": "string"
                },
                "hasPrice": {
                  "type": "boolean",
                  "description": "Whether the provider returned a price and currency. If false, omit both when updating."
                },
                "imageUrls": {
                  "type": "object",
                  "additionalProperties": {
                    "type": "string"
                  },
                  "description": "Legacy first-image URLs."
                },
                "images": {
                  "type": "array",
                  "items": {
                    "type": "object",
                    "properties": {
                      "id": {
                        "type": [
                          "string",
                          "null"
                        ]
                      },
                      "original": {
                        "type": "string"
                      },
                      "requested": {
                        "type": "string"
                      }
                    },
                    "required": [
                      "original",
                      "requested"
                    ],
                    "additionalProperties": false
                  },
                  "description": "All product images, in server order."
                },
                "reviewStatus": {
                  "type": "object",
                  "additionalProperties": {
                    "type": "string"
                  }
                },
                "availability": {
                  "type": "string"
                }
              },
              "additionalProperties": true,
              "description": "Product"
            },
            "description": "Catalog product records returned for this page."
          },
          "status": {
            "type": "object",
            "additionalProperties": true,
            "description": "WhatsApp operation, delivery, membership, catalog, or account state for this record."
          }
        },
        "required": [
          "id",
          "name",
          "products",
          "status"
        ],
        "additionalProperties": false,
        "description": "CatalogCollection"
      },
      "description": "Named WhatsApp Business catalog collections."
    }
  },
  "required": [
    "collections"
  ],
  "additionalProperties": false,
  "description": "{ collections: CatalogCollection[]; }"
}
```

## Product Create (`productCreate`)

Create a product in the connected business catalog. Price and currency are optional as a pair; send image bytes as $base64 or image URL objects.

`POST /baileys/business/productCreate/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `create` | yes | ProductCreate |

Response `result` structure:

```json
{
  "type": "object",
  "properties": {
    "name": {
      "type": "string",
      "minLength": 1
    },
    "description": {
      "type": "string"
    },
    "price": {
      "type": "number",
      "description": "Optional raw price. Omit together with currency for a no-price product."
    },
    "currency": {
      "type": "string",
      "minLength": 1,
      "description": "Optional currency, required only when price is supplied."
    },
    "retailerId": {
      "type": "string"
    },
    "url": {
      "type": "string"
    },
    "isHidden": {
      "type": [
        "boolean",
        "null"
      ],
      "description": "Visibility returned by the provider; null if not reported."
    },
    "id": {
      "type": "string"
    },
    "hasPrice": {
      "type": "boolean",
      "description": "Whether the provider returned a price and currency. If false, omit both when updating."
    },
    "imageUrls": {
      "type": "object",
      "additionalProperties": {
        "type": "string"
      },
      "description": "Legacy first-image URLs."
    },
    "images": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "id": {
            "type": [
              "string",
              "null"
            ]
          },
          "original": {
            "type": "string"
          },
          "requested": {
            "type": "string"
          }
        },
        "required": [
          "original",
          "requested"
        ],
        "additionalProperties": false
      },
      "description": "All product images, in server order."
    },
    "reviewStatus": {
      "type": "object",
      "additionalProperties": {
        "type": "string"
      }
    },
    "availability": {
      "type": "string"
    }
  },
  "additionalProperties": true,
  "description": "Product"
}
```

## Product Delete (`productDelete`)

Delete the specified product IDs from the connected business catalog. Verify the deleted count.

`POST /baileys/business/productDelete/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `productIds` | yes | Product Ids for Product Delete. |

Response `result` structure:

```json
{
  "type": "object",
  "properties": {
    "deleted": {
      "type": "number",
      "description": "number"
    }
  },
  "required": [
    "deleted"
  ],
  "additionalProperties": false,
  "description": "{ deleted: number; }"
}
```

## Product Update (`productUpdate`)

Replace the product fields and ordered image list. Omit price and currency together for no-price products. Include all retained and new images; omitted images are removed. isHidden defaults to false.

`POST /baileys/business/productUpdate/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `productId` | yes | string |
| `update` | yes | ProductUpdate |

Response `result` structure:

```json
{
  "type": "object",
  "properties": {
    "name": {
      "type": "string",
      "minLength": 1
    },
    "description": {
      "type": "string"
    },
    "price": {
      "type": "number",
      "description": "Optional raw price. Omit together with currency for a no-price product."
    },
    "currency": {
      "type": "string",
      "minLength": 1,
      "description": "Optional currency, required only when price is supplied."
    },
    "retailerId": {
      "type": "string"
    },
    "url": {
      "type": "string"
    },
    "isHidden": {
      "type": [
        "boolean",
        "null"
      ],
      "description": "Visibility returned by the provider; null if not reported."
    },
    "id": {
      "type": "string"
    },
    "hasPrice": {
      "type": "boolean",
      "description": "Whether the provider returned a price and currency. If false, omit both when updating."
    },
    "imageUrls": {
      "type": "object",
      "additionalProperties": {
        "type": "string"
      },
      "description": "Legacy first-image URLs."
    },
    "images": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "id": {
            "type": [
              "string",
              "null"
            ]
          },
          "original": {
            "type": "string"
          },
          "requested": {
            "type": "string"
          }
        },
        "required": [
          "original",
          "requested"
        ],
        "additionalProperties": false
      },
      "description": "All product images, in server order."
    },
    "reviewStatus": {
      "type": "object",
      "additionalProperties": {
        "type": "string"
      }
    },
    "availability": {
      "type": "string"
    }
  },
  "additionalProperties": true,
  "description": "Product"
}
```

## Update Bussines Profile (`updateBussinesProfile`)

Update bussines profile using the connected WhatsApp account and return the server result.

`POST /baileys/business/updateBussinesProfile/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `args` | yes | UpdateBussinesProfileProps |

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

## Update Cover Photo (`updateCoverPhoto`)

Update cover photo using the connected WhatsApp account and return the server result.

`POST /baileys/business/updateCoverPhoto/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `photo` | yes | WAMediaUpload |

Response `result` structure:

```json
{
  "type": "number",
  "description": "number"
}
```

## Remove Cover Photo (`removeCoverPhoto`)

Remove or revoke cover photo using the connected WhatsApp account and return the server result.

`POST /baileys/business/removeCoverPhoto/{instanceName}`

| Field | Required | Meaning |
|---|---:|---|
| `id` | yes | string |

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
