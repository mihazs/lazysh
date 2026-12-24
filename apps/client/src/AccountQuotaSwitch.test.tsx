// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import CompanionSettingsPanel from "./CompanionSettingsPanel";
import { parseAccountQuotaPolicy } from "./AccountQuotaSwitch";
import { answer, calls } from "./test/routedInvoke";
import { accountQuotaPolicy, companionSettings } from "./test/agentBoardData";
vi.mock("@tauri-apps/api/core",async original=>({...await original<typeof import("@tauri-apps/api/core")>(),invoke:vi.fn()}));
afterEach(()=>{cleanup();vi.clearAllMocks();});
const label="Allow account usage reads on this host";

it("refuses an answer it cannot show as a switch",()=>{
  expect(parseAccountQuotaPolicy(accountQuotaPolicy)).toEqual(accountQuotaPolicy);
  for(const value of [null,{...accountQuotaPolicy,schemaVersion:2},{...accountQuotaPolicy,revision:-1},{...accountQuotaPolicy,accountQuotaEnabled:"true"},companionSettings])expect(()=>parseAccountQuotaPolicy(value)).toThrow();
});
it("turns account usage reads off with the revision it read",async()=>{
  answer({get_companion_settings:[companionSettings],update_account_quota_policy:[{...accountQuotaPolicy,revision:3,accountQuotaEnabled:false}]});
  render(<CompanionSettingsPanel sessionId="host-a"/>);
  const box=await screen.findByLabelText(label);expect(box).toHaveProperty("checked",true);
  fireEvent.click(box);fireEvent.click(screen.getByRole("button",{name:"Save account usage switch"}));
  await screen.findByText("Account usage switch saved for new reads.");
  expect(calls("update_account_quota_policy")[0][1]).toEqual({sessionId:"host-a",policy:{expectedRevision:2,accountQuotaEnabled:false}});
  expect(box).toHaveProperty("checked",false);
});
it("asks for a companion update instead of offering the switch to an older one",async()=>{
  answer({get_companion_settings:[companionSettings],get_account_quota_policy:[()=>Promise.reject({kind:"account_quota_policy_companion_required",message:"Update the host companion to change these switches"})]});
  render(<CompanionSettingsPanel sessionId="old"/>);
  await screen.findByText("The account usage switch needs a newer host companion. Update the companion on this host to change it.");
  expect(screen.queryByLabelText(label)).toBeNull();expect(screen.queryByRole("alert")).toBeNull();
});
