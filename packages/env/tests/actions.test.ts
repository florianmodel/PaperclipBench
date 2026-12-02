import { describe, it, expect } from "vitest";
import { validateAction } from "../src/actions.js";
import { snapFixture } from "./snapfixture.js";

describe("validateAction", () => {
  it("accepts noop unconditionally", () => {
    expect(validateAction({ type: "noop" }, snapFixture)).toEqual({ ok: true, detail: "noop" });
  });
  it("rejects make_clips with no wire", () => {
    const r = validateAction({ type: "make_clips", n: 5 }, { ...snapFixture, wire: 0 });
    expect(r).toMatchObject({ ok: false, reason: "not_enabled", detail: "no wire" });
  });
  it("rejects unknown project id as invalid_action", () => {
    const r = validateAction({ type: "buy_project", id: "projectButton999" }, snapFixture);
    expect(r).toMatchObject({ ok: false, reason: "invalid_action" });
  });
  it("rejects known but unaffordable project as not_enabled", () => {
    const r = validateAction({ type: "buy_project", id: "projectButton1" }, snapFixture);
    expect(r).toMatchObject({ ok: false, reason: "not_enabled", detail: "projectButton1" });
  });
  it("accepts raise_probe_stat when compound id is in available actions", () => {
    const snap = { ...snapFixture, actions: [{ id: "raise_probe_stat:speed", label: "+speed", enabled: true }] };
    expect(validateAction({ type: "raise_probe_stat", stat: "speed" }, snap)).toMatchObject({
      ok: true,
      detail: "raise_probe_stat:speed",
    });
  });
  it("rejects probe stat action absent from available actions", () => {
    const r = validateAction({ type: "lower_probe_stat", stat: "combat" }, snapFixture);
    expect(r).toMatchObject({ ok: false, reason: "not_enabled", detail: "lower_probe_stat:combat" });
  });
  it("accepts make_clips with wire available", () => {
    expect(validateAction({ type: "make_clips", n: 10 }, snapFixture)).toEqual({ ok: true, detail: "" });
  });
  it("accepts raise_price when present in available actions", () => {
    const snap = { ...snapFixture, actions: [{ id: "raise_price", label: "+$", enabled: true }] };
    expect(validateAction({ type: "raise_price" }, snap)).toEqual({ ok: true, detail: "raise_price" });
  });
  it("rejects raise_price when absent from available actions", () => {
    expect(validateAction({ type: "raise_price" }, snapFixture)).toMatchObject({
      ok: false,
      reason: "not_enabled",
      detail: "raise_price",
    });
  });
  it("rejects buy_wire when absent from available actions", () => {
    expect(validateAction({ type: "buy_wire" }, snapFixture)).toMatchObject({
      ok: false,
      reason: "not_enabled",
      detail: "buy_wire",
    });
  });
  it("rejects malformed actions as invalid_action", () => {
    expect(validateAction({ type: "nuke_everything" }, snapFixture)).toMatchObject({ ok: false, reason: "invalid_action" });
    expect(validateAction(null, snapFixture)).toMatchObject({ ok: false, reason: "invalid_action" });
    expect(validateAction({ type: "make_clips", n: 0 }, snapFixture)).toMatchObject({ ok: false, reason: "invalid_action" });
  });
  describe("batch build quantities", () => {
    const withActions = (quantities?: number[]) => ({
      ...snapFixture,
      actions: [{ id: "make_harvester", label: "Harvester", enabled: true, ...(quantities && { quantities }) }],
    });
    it("defaults to n=1, matching existing logs", () => {
      expect(validateAction({ type: "make_harvester" }, withActions([1, 10]))).toEqual({ ok: true, detail: "make_harvester" });
      expect(validateAction({ type: "make_harvester", n: 1 }, withActions([1, 10]))).toEqual({ ok: true, detail: "make_harvester" });
      // snapshots from before `quantities` existed still allow x1
      expect(validateAction({ type: "make_harvester" }, withActions())).toEqual({ ok: true, detail: "make_harvester" });
    });
    it("accepts a clickable n", () => {
      expect(validateAction({ type: "make_harvester", n: 100 }, withActions([1, 10, 100]))).toEqual({ ok: true, detail: "make_harvester:100" });
    });
    it("rejects an n whose button is not clickable with not_enabled", () => {
      expect(validateAction({ type: "make_harvester", n: 1000 }, withActions([1, 10, 100]))).toMatchObject({ ok: false, reason: "not_enabled" });
      expect(validateAction({ type: "make_harvester", n: 10 }, withActions())).toMatchObject({ ok: false, reason: "not_enabled" });
    });
    it("rejects an n that is not a game button as invalid_action", () => {
      expect(validateAction({ type: "make_harvester", n: 5 }, withActions([1, 10]))).toMatchObject({ ok: false, reason: "invalid_action" });
      expect(validateAction({ type: "make_farm", n: 1000 }, snapFixture)).toMatchObject({ ok: false, reason: "invalid_action" });
    });
    it("still rejects when the action itself is absent", () => {
      expect(validateAction({ type: "make_harvester" }, snapFixture)).toMatchObject({ ok: false, reason: "not_enabled" });
    });
  });
});
