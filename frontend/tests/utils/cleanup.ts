// Cleanup helpers for the users the end-to-end suite creates.
//
// WHICH DATABASE: there is no dedicated test database. The suite runs against
// the *dev* Postgres of the running Compose stack — the same rows the admin UI
// shows. That means `isTestUserEmail` below is the only thing standing between
// a test run and real local data, so it is deliberately narrow: it matches the
// exact shape `randomEmail()` mints (`test_<random>@example.com`) and nothing
// else, and it excludes `FIRST_SUPERUSER` explicitly. `deleteUsers` re-checks
// that guard at the call site. Widen either at your peril.
import path from "node:path"
import { fileURLToPath } from "node:url"
import { LoginService, OpenAPI, UsersService } from "../../src/client"
import { firstSuperuser, firstSuperuserPassword } from "../config.ts"

OpenAPI.BASE = process.env.VITE_API_URL ?? "http://localhost:8000"

// Gitignored alongside the auth state; written by `users.setup.ts`, read by
// `users.teardown.ts`.
export const baselineFile = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../playwright/.state/users-baseline.json",
)

export type CleanupUser = {
  id: string
  email: string
  is_superuser?: boolean
}

// Exactly what `randomEmail()` produces; the random part may be empty.
const TEST_EMAIL = /^test_[a-z0-9]*@example\.com$/i

export const isTestUserEmail = (email: string): boolean => {
  if (email.toLowerCase() === firstSuperuser.toLowerCase()) {
    return false
  }
  return TEST_EMAIL.test(email)
}

export const loginAsSuperuser = async (): Promise<void> => {
  const token = await LoginService.loginAccessToken({
    formData: { username: firstSuperuser, password: firstSuperuserPassword },
  })
  OpenAPI.TOKEN = token.access_token
}

export const listUsers = async (): Promise<CleanupUser[]> => {
  const found: CleanupUser[] = []
  const limit = 100
  let skip = 0

  while (true) {
    const page = await UsersService.readUsers({ skip, limit })
    found.push(...page.data)
    skip += limit
    if (skip >= page.count || page.data.length === 0) {
      return found
    }
  }
}

export const listTestUsers = async (): Promise<CleanupUser[]> =>
  (await listUsers()).filter((user) => isTestUserEmail(user.email))

export const listRealUserEmails = async (): Promise<string[]> =>
  (await listUsers())
    .map((user) => user.email)
    .filter((email) => !isTestUserEmail(email))
    .sort()

export const deleteUsers = async (users: CleanupUser[]): Promise<number> => {
  for (const user of users) {
    if (user.email.toLowerCase() === firstSuperuser.toLowerCase()) {
      throw new Error(
        `refusing to delete the first superuser (${firstSuperuser})`,
      )
    }
  }
  for (const user of users) {
    await UsersService.deleteUser({ userId: user.id })
  }
  return users.length
}
