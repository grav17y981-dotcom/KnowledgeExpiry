# Demo media replacement guide

The public site intentionally ships without a fabricated product video. Until a reviewed recording is available, the `Watch demo` section renders a static synthetic preview and makes no media request.

## Recording sequence

Use only fictional data in a Slack developer sandbox:

1. Post older guidance that production deploys through Heroku.
2. Post newer guidance explicitly replacing Heroku with Vercel.
3. Ask for the current production deployment process.
4. Show KnowledgeExpiry retrieving and attributing both sources.
5. Show the earlier guidance marked `Superseded` with a `Strong replacement signal`.
6. Show a human verifying the result.

Keep the finished recording between 60 and 90 seconds. Hide tokens, environment variables, workspace details, unrelated conversations, browser profiles, and provider dashboards.

## Future public paths

After the recording has been reviewed, add:

- `public/media/knowledgeexpiry-demo.webm`
- `public/media/knowledgeexpiry-demo.mp4` as a compatibility fallback
- `public/media/knowledgeexpiry-demo.vtt` with accurate English captions
- `public/media/knowledgeexpiry-demo-poster.webp`

Then replace the static preview inside the `#watch-demo` section with a native `<video controls preload="metadata">` element. Include both video formats, the caption track, the poster, and useful fallback text. Do not add autoplay, analytics, third-party players, or a backend dependency.

Before publishing, verify keyboard controls, captions, reduced-motion behavior, mobile layout, file sizes, and that no private Slack content or credentials appear in any frame.
