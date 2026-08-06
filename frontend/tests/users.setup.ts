// Record which real accounts exist before the run, so `users.teardown.ts` can
// assert the `user` table came back to exactly that set afterwards.
import fs from "node:fs"
import path from "node:path"
import { test as setup } from "@playwright/test"
import { UsersService } from "../src/client"
import {
  baselineFile,
  isTestUserEmail,
  loginAsSuperuser,
} from "./utils/cleanup.ts"

setup("record the user baseline", async () => {
  await loginAsSuperuser()

  const emails: string[] = []
  const limit = 100
  let skip = 0
  while (true) {
    const page = await UsersService.readUsers({ skip, limit })
    for (const user of page.data) {
      if (!isTestUserEmail(user.email)) {
        emails.push(user.email)
      }
    }
    skip += limit
    if (skip >= page.count || page.data.length === 0) {
      break
    }
  }

  fs.mkdirSync(path.dirname(baselineFile), { recursive: true })
  fs.writeFileSync(baselineFile, JSON.stringify(emails.sort(), null, 2))
})
