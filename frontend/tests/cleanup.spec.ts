import { expect, test } from "@playwright/test"
import { UsersService } from "../src/client"
import { firstSuperuser } from "./config.ts"
import {
  deleteUsers,
  isTestUserEmail,
  listTestUsers,
  loginAsSuperuser,
} from "./utils/cleanup.ts"
import { createUser } from "./utils/privateApi.ts"
import { randomEmail, randomPassword } from "./utils/random"

test.describe("test-user cleanup predicate", () => {
  test("matches the emails the suite mints", () => {
    expect(isTestUserEmail(randomEmail())).toBe(true)
    expect(isTestUserEmail("test_abc123@example.com")).toBe(true)
    // `randomEmail()` can produce an empty random part.
    expect(isTestUserEmail("test_@example.com")).toBe(true)
  })

  test("never matches the first superuser", () => {
    expect(isTestUserEmail(firstSuperuser)).toBe(false)
    expect(isTestUserEmail(firstSuperuser.toUpperCase())).toBe(false)
  })

  test("never matches a real-looking account", () => {
    expect(isTestUserEmail("maria@company.com")).toBe(false)
    expect(isTestUserEmail("contest_winner@example.com")).toBe(false)
    expect(isTestUserEmail("test_abc@company.com")).toBe(false)
  })
})

test.describe("test-user cleanup", () => {
  test("lists test users, superusers included, and never the first superuser", async () => {
    await loginAsSuperuser()

    const plain = await createUser({
      email: randomEmail(),
      password: randomPassword(),
    })
    const promoted = await createUser({
      email: randomEmail(),
      password: randomPassword(),
    })
    await UsersService.updateUser({
      userId: promoted.id,
      requestBody: { is_superuser: true },
    })

    try {
      const found = await listTestUsers()
      const emails = found.map((user) => user.email)

      expect(emails).toContain(plain.email)
      expect(emails).toContain(promoted.email)
      expect(emails).not.toContain(firstSuperuser)
      expect(
        found.find((user) => user.email === promoted.email)?.is_superuser,
      ).toBe(true)
    } finally {
      await deleteUsers([plain, promoted])
    }

    const remaining = (await listTestUsers()).map((user) => user.email)
    expect(remaining).not.toContain(plain.email)
    expect(remaining).not.toContain(promoted.email)
  })

  test("refuses to delete the first superuser", async () => {
    await loginAsSuperuser()
    const me = await UsersService.readUserMe()
    expect(me.email).toBe(firstSuperuser)

    await expect(deleteUsers([me])).rejects.toThrow(/first superuser/i)

    // Still there.
    expect((await UsersService.readUserMe()).email).toBe(firstSuperuser)
  })
})
