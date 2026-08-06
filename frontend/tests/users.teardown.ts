// Runs after every project that depends on `setup`, pass or fail, so a spec
// that dies mid-way still gets its user swept.
import fs from "node:fs"
import { expect, test as teardown } from "@playwright/test"
import {
  baselineFile,
  deleteUsers,
  listRealUserEmails,
  listTestUsers,
  loginAsSuperuser,
} from "./utils/cleanup.ts"

teardown("delete the users this run created", async () => {
  await loginAsSuperuser()

  const swept = await deleteUsers(await listTestUsers())

  expect(
    (await listTestUsers()).map((user) => user.email),
    "test users survived the run",
  ).toEqual([])

  if (fs.existsSync(baselineFile)) {
    const baseline: string[] = JSON.parse(fs.readFileSync(baselineFile, "utf8"))
    expect(
      await listRealUserEmails(),
      "the user table did not come back",
    ).toEqual(baseline)
  }
  console.log(`cleanup: swept ${swept} test users`)
})
