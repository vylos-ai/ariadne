# Third-party notices

## Why this file exists instead of a `LICENSE`

Ariadne's repo skeleton — `backend/app/{api,core,alembic}/`, `models.py`,
`crud.py`, `utils.py`, `main.py`, `frontend/`, `compose*.yml`, `hooks/`,
`.github/workflows/`, `scripts/`, `deployment.md`, `development.md` — was
transplanted in from the Vylos FastAPI template (task 0042), which derives from
[full-stack-fastapi-template](https://github.com/fastapi/full-stack-fastapi-template).
That code is MIT-licensed, and MIT requires its copyright notice to travel with
it. The notice is reproduced below.

**Ariadne's own licence is not declared here, because it is not decided.** It is
an open question in `CLAUDE.md` ("Licensing/positioning"), tangled up with
whether this is a standalone product or a consulting wedge — and, since task
0040, with Neo4j Community Edition being GPLv3. Ariadne talks to Neo4j as a
separate server over Bolt, using the Apache-2.0 `neo4j` Python driver, which is
the normal arrangement and is not generally treated as creating a derivative
work. *Bundling* a Neo4j server into a self-hosted distribution is the case
that needs a real answer, and it is not offered today. Putting a root `LICENSE` file
in place would answer that question by accident. When it is answered
deliberately, add `LICENSE` and leave this file as the third-party attribution
it is.

---

## full-stack-fastapi-template

MIT License

Copyright (c) 2019 Sebastián Ramírez

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

---

## Vendored frontend assets

`frontend/` carries the template's dependency set; licences for those are in
`node_modules/` per package and in `bun.lock`. Nothing is vendored into the
repo as a committed bundle — `src/ariadne/static/vendor/mermaid.min.js`, the
only such file Ariadne ever had, was deleted with the old web UI in task 0042.
