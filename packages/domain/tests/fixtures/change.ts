import { History } from "@thomasfosterau/effect-domain";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

/** What a save made straight through a repository, not by a command, says it did. */
export const change: History.Change = {
  action: "update",
  at: DateTime.makeUnsafe(0),
  actor: Option.none(),
  details: History.noDetails,
};
