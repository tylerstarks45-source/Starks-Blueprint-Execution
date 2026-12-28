import { declareExtensionPoint } from "../cognitive-foundation/extension-points";
import {
  EP_TEI_LIFECYCLE_ASSESSED,
  EP_TEI_TREND_TRACKED,
  EP_TEI_VELOCITY_MEASURED,
  EP_TEI_ADOPTION_EVALUATED,
  EP_TEI_OUTLOOK_FORECASTED,
  EP_TEI_RECOMMENDATION_PRODUCED,
  EP_TEI_CHANGE_DETECTED,
  EP_TEI_REBUILD_COMPLETE,
} from "./types";

export function declareTechnologyEvolutionExtensionPoints(): void {
  declareExtensionPoint({
    id: EP_TEI_LIFECYCLE_ASSESSED,
    description:
      "Reserved for future lifecycle evidence adapters. The current rebuild uses deterministic catalog estimates; no live source consumer is registered.",
    declaredBy: "technology-evolution",
  });

  declareExtensionPoint({
    id: EP_TEI_TREND_TRACKED,
    description:
      "Reserved for future trend evidence adapters. The current rebuild uses deterministic catalog estimates; no live source consumer is registered.",
    declaredBy: "technology-evolution",
  });

  declareExtensionPoint({
    id: EP_TEI_VELOCITY_MEASURED,
    description:
      "Reserved for future release-velocity evidence adapters. The current rebuild uses deterministic catalog estimates; no live source consumer is registered.",
    declaredBy: "technology-evolution",
  });

  declareExtensionPoint({
    id: EP_TEI_ADOPTION_EVALUATED,
    description:
      "Reserved for future adoption evidence adapters. The current rebuild uses deterministic catalog estimates; no live source consumer is registered.",
    declaredBy: "technology-evolution",
  });

  declareExtensionPoint({
    id: EP_TEI_OUTLOOK_FORECASTED,
    description:
      "Reserved for future outlook evidence adapters. The current rebuild uses deterministic catalog estimates; no live source consumer is registered.",
    declaredBy: "technology-evolution",
  });

  declareExtensionPoint({
    id: EP_TEI_RECOMMENDATION_PRODUCED,
    description:
      "Reserved for future organization-specific recommendation filters. The current rebuild generates deterministic recommendations; no consumer is registered.",
    declaredBy: "technology-evolution",
  });

  declareExtensionPoint({
    id: EP_TEI_CHANGE_DETECTED,
    description:
      "Reserved for future technology-change event consumers. The current rebuild does not emit change events or trigger external operations.",
    declaredBy: "technology-evolution",
  });

  declareExtensionPoint({
    id: EP_TEI_REBUILD_COMPLETE,
    description:
      "Reserved for future post-rebuild consumers. The current rebuild does not dispatch this event or trigger downstream operations.",
    declaredBy: "technology-evolution",
  });
}
