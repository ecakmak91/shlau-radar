/**
 * The live test list: who may use paid providers.
 */
import assert from "node:assert/strict"
import { describe, test } from "node:test"

import { isLiveUser, liveChoice, liveTestEmails } from "@/lib/live"

describe("live test list", () => {
  test("parses a comma-separated list, case-insensitively, dropping junk", () => {
    assert.deepEqual(liveTestEmails(" Rep@Example.com ,, not-an-email, two@example.org "), ["rep@example.com", "two@example.org"])
    assert.deepEqual(liveTestEmails(undefined), [])
  })

  test("only listed reps are live; nobody when the list is empty", () => {
    assert.equal(isLiveUser("REP@example.com", "rep@example.com"), true)
    assert.equal(isLiveUser("other@example.com", "rep@example.com"), false)
    assert.equal(isLiveUser(null, "rep@example.com"), false)
    assert.equal(isLiveUser("rep@example.com", ""), false)
    assert.equal(isLiveUser("rep@example.com.evil", "rep@example.com"), false)
  })

  test("a live provider setting only applies to listed reps", () => {
    process.env.LIVE_TEST_EMAILS = "rep@example.com"
    try {
      assert.equal(liveChoice("Bedrock ", "bedrock", "rep@example.com"), true)
      assert.equal(liveChoice("bedrock", "bedrock", "other@example.com"), false)
      assert.equal(liveChoice("mock", "bedrock", "rep@example.com"), false)
      assert.equal(liveChoice(undefined, "bedrock", "rep@example.com"), false)
    } finally {
      delete process.env.LIVE_TEST_EMAILS
    }
  })
})
