# Repository instructions

Keep non-development work out of version control. Save screenshots, recordings,
galleries, exports, presentation files, and other one-off deliverables under
`artifacts/` at the repository root. Use a descriptive subfolder for each task.

If a tool must write these files elsewhere, add a narrowly scoped rule to
`.gitignore` and verify it with `git check-ignore -v`. Check `git status --short`
before finishing. Never stage these outputs or force-add ignored files.

Keep game assets, test fixtures, source code, and project documentation in their
normal tracked locations. Leave previously tracked artifacts alone unless the
user asks to change them.
