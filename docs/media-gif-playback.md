# Video GIF playback

The WhatsApp Baileys `POST /message/sendMedia/{instanceName}` route accepts two optional video-only fields, adapted from [Evolution PR #2540](https://github.com/evolution-foundation/evolution-api/pull/2540), merged into develop at `66f303fa19384ec327445b88323abbc04d487e1f` on 2026-05-17. That change was not included in the published 2.3.8 tag. The existing Evolution license/notice is retained.

Example JSON body:

```json
{
  "number": "15551234567",
  "mediatype": "video",
  "media": "https://example.invalid/animation.mp4",
  "gifPlayback": true,
  "gifAttribution": 0
}
```

Use a compatible video (for example MP4). `gifPlayback` accepts booleans and multipart strings `true`/`false`; `gifAttribution` accepts 0 (none), 1 (GIPHY), 2 (TENOR), or their string forms. Omitted fields preserve ordinary video behavior. Other media types and non-Baileys providers reject supplied flags; animated stickers remain unchanged. The metadata does not convert arbitrary raw GIF bytes to MP4 and does not guarantee client rendering. Existing outbound safety and send path remain in place.

## Verify

`node --experimental-strip-types --test test/media-gif-options.test.ts` covers the normalization function. Run build, JSON/multipart route validation, generated runtime OpenAPI audit and outbound safety tests in the integration batch, then verify real rendering on a disposable account. Rollback by reverting the optional fields and mapping; no database or auth state changes.
