import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
  ThumbnailBuilder,
  type APIContainerComponent,
} from "discord.js";
import { SCAN_CARD_ACTIONS, type ScanCardActionId } from "./botPresentation";
import {
  SCAN_CARD_THESIS_PREFIX,
  type ScanCardThesis,
} from "./scanCardModel";
import type { LiveTokenAnalytics, ScannerEmbedPayload } from "./solanaScanner";

export const SCAN_CARD_FLAGS = MessageFlags.IsComponentsV2;

export type { ScanCardThesis };

export interface ScanCardInput {
  payload: ScannerEmbedPayload;
  scan: LiveTokenAnalytics;
  callId?: number;
  theses?: ScanCardThesis[];
}

const DISCORD_ACTION_STYLES: Record<ScanCardActionId, ButtonStyle> = {
  copyCa: ButtonStyle.Secondary,
  refresh: ButtonStyle.Success,
  addThesis: ButtonStyle.Primary,
  pnlCard: ButtonStyle.Secondary,
  close: ButtonStyle.Danger,
};

/**
 * Render a scan as one Discord Components V2 container: the stats, the thesis
 * notes and every button live inside the same bordered box, so there is no
 * row of loose buttons under the embed and no red dismiss button.
 */
export function buildScanCardContainer(input: ScanCardInput): ContainerBuilder {
  const { payload, scan, callId, theses = [] } = input;
  const container = new ContainerBuilder().setAccentColor(payload.color);

  const header = new TextDisplayBuilder().setContent(
    [payload.title, payload.description].filter(Boolean).join("\n"),
  );
  if (payload.thumbnailUrl) {
    container.addSectionComponents((section) =>
      section
        .addTextDisplayComponents(header)
        .setThumbnailAccessory(
          new ThumbnailBuilder().setURL(payload.thumbnailUrl!),
        ),
    );
  } else {
    container.addTextDisplayComponents(header);
  }

  if (payload.fields.length > 0) {
    container.addSeparatorComponents(
      new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small),
    );
    for (const field of payload.fields) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`**${field.name}**\n${field.value}`),
      );
    }
  }

  if (payload.footerText) {
    container.addSeparatorComponents(
      new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(false),
    );
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(payload.footerText),
    );
  }

  for (const thesis of theses) {
    container.addSeparatorComponents(
      new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(false),
    );
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`**${thesis.name}**\n${thesis.value}`),
    );
  }

  container.addSeparatorComponents(
    new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small),
  );

  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      ...SCAN_CARD_ACTIONS.map((action) => {
        const customId =
          action.id === "copyCa"
            ? `scan:copy:${scan.mint}`
            : action.id === "close"
              ? `scan:close:${scan.mint}`
              : action.id === "refresh"
                ? `scan:refresh:${scan.mint}`
                : action.id === "addThesis"
                  ? callId === undefined
                    ? `scan:thesis:${scan.mint}`
                    : `call:thesis:${callId}`
                  : `scan:pnl:${scan.mint}`;
        return new ButtonBuilder()
          .setCustomId(customId)
          .setLabel(action.label)
          .setEmoji(action.emoji)
          .setStyle(DISCORD_ACTION_STYLES[action.id]);
      }),
    ),
  );

  return container;
}

/** Replace the thesis blocks inside an already-posted scan container. */
export function withThesesOnContainer(
  existing: APIContainerComponent,
  theses: ScanCardThesis[],
): ContainerBuilder {
  const children = ((existing.components ?? []) as unknown) as Array<
    Record<string, unknown>
  >;
  const isThesisText = (child: Record<string, unknown>) =>
    child.type === 10 &&
    typeof child.content === "string" &&
    child.content.startsWith(`**${SCAN_CARD_THESIS_PREFIX}`);
  const isThesisSeparator = (child: Record<string, unknown>, next?: Record<string, unknown>) =>
    child.type === 14 && Boolean(next && isThesisText(next));

  // Drop the previous thesis blocks (their separators and text).
  const kept: Array<Record<string, unknown>> = [];
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index]!;
    if (isThesisText(child) || isThesisSeparator(child, children[index + 1])) continue;
    kept.push(child);
  }

  // Insert the new thesis blocks above the final divider that precedes the buttons.
  const firstActionRow = kept.findIndex((child) => child.type === 1);
  const insertAt = firstActionRow > 0 ? firstActionRow - 1 : kept.length;
  const thesisBlocks = theses.flatMap((thesis) => [
    { type: 14, spacing: 1, divider: false },
    { type: 10, content: `**${thesis.name}**\n${thesis.value}` },
  ]);

  return new ContainerBuilder({
    ...existing,
    components: [
      ...kept.slice(0, insertAt),
      ...thesisBlocks,
      ...kept.slice(insertAt),
    ] as never,
  });
}
