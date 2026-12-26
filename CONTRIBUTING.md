# Contributing to DistillStudio

Thanks for helping! Bug reports, new languages, new scene types, and docs fixes are all welcome.

## Before you start

- **Small fixes:** open a pull request directly.
- **New features, scene types, or dependencies:** open an issue first, so you don't build something that can't be merged.
- **Security problems:** don't open an issue. Follow [SECURITY.md](./SECURITY.md).

What fits: things that help people make clear, honest explainer videos, for free, on their own computer. See the [roadmap](./ROADMAP.md).

What usually doesn't: features that only work with a paid service, tracking, starter videos with unsourced facts, or dependencies with licenses that conflict with MIT.

## Set up

You need Node.js 22 or newer.

```bash
git clone https://github.com/YOUR-USERNAME/distill-studio.git   # your fork
cd distill-studio
npm install
npx playwright install chromium   # for browser tests and MP4 export
npm run dev
```

Open http://localhost:3000. You don't need any API key.

## Make a change

1. Create a branch from `main`, such as `fix/caption-overlap` or `feat/portuguese`.
2. Keep it to one topic. Two small pull requests are easier to review than one big one.
3. Add a test that fails without your change. Screenshots or a short clip are enough for purely visual changes.
4. Run the checks:

   ```bash
   npm run lint
   npm run typecheck
   npm test
   npm run build
   npm run test:e2e    # every external API is mocked
   ```

5. Open a pull request. Its title becomes the commit message on `main`, so start it with a type:

   | Type | Use it for | Example |
   |---|---|---|
   | `feat:` | something new for users | `feat: add Portuguese` |
   | `fix:` | a bug fix | `fix: keep captions inside the safe zone` |
   | `docs:` | documentation only | `docs: explain FFmpeg setup` |
   | `chore:` | everything else | `chore: update Vitest` |

   Add `!` for a change that breaks existing projects, such as `feat!: rename a scene prop`.

Commits inside your branch can be messy, because pull requests are squashed into one commit.

**Used AI to help?** That's fine. You're responsible for the result, so read it, run it, and be ready to explain it.

## What happens next

The [maintainer](./GOVERNANCE.md) reviews every pull request and aims to reply within 3 days. On your first pull request, the automated checks wait for a maintainer to start them. `verify`, `e2e`, and `title` must pass before a merge.

## Common contributions

### Add a language
Extend `LanguageId` in `src/engine/types.ts`, then add the entry to `src/engine/languages.ts`. A fluent speaker should check the example topics and the preview text.

### Add a scene type
Open a "New scene type" issue first. Then:

1. Add its name to `PrimitiveType` in `src/engine/types.ts`.
2. Draw it in `src/engine/primitives/Primitives.tsx`: the component, its `case` in the renderer, and its `PRIMITIVE_META` entry.
3. Add its prompt and `parse` function in `src/engine/storyboardPrimitives.ts`. AI replies are untrusted, so `parse` must return `null` when the data is too incomplete to draw truthfully.
4. Add tests next to the existing ones in `src/engine/__tests__/`.

Every scene must:

- **Draw only from the current frame.** No timers, `Math.random()`, `Date.now()`, or CSS animations. The MP4 export captures one frame at a time, so those would make the export differ from the preview.
- **Work in both `16:9` and `9:16`,** and in all four style packs.
- **Never invent data.** Show nothing rather than a made-up number.

### Change a starter video
Every fact needs a source in the comment at the top of `src/engine/categories.ts`, and each starter must keep a pacing score of at least 90.

## License

By contributing, you agree that your work is released under the [MIT License](./LICENSE). Everyone taking part follows the [Code of Conduct](./CODE_OF_CONDUCT.md).
