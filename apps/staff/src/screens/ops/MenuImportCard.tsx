import { useMemo, useRef, useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import type { MenuImportReport } from "@servision/api-client";
import { client } from "../../api.ts";
import { Banner, Button, Card, SectionTitle } from "../../components/ui.tsx";
import { opsErrorMessage } from "../../ops/errors.ts";
import { ops } from "../../i18n/ops.ts";
import { radius, space, type, usePalette, type Palette } from "../../theme.ts";

/** The backend refuses more than 256 KB; saying so before the upload saves a round trip. */
const MAX_BYTES = 256 * 1024;

function makeStyles(p: Palette) {
  return StyleSheet.create({
    input: {
      minHeight: 160,
      maxHeight: 280,
      borderRadius: radius.md,
      borderWidth: 1.5,
      borderColor: p.line,
      backgroundColor: p.paper,
      padding: space.md,
      fontSize: 14,
      fontFamily: "Courier",
      color: p.ink,
      textAlignVertical: "top",
    },
    hint: { ...type.meta, color: p.muted },
    count: { fontSize: 16, fontWeight: "700", color: p.ink },
    row: { ...type.meta, color: p.ink, fontFamily: "Courier" },
    errorRow: { ...type.meta, color: p.critInk, fontFamily: "Courier" },
    buttons: { flexDirection: "row", gap: space.sm },
    grow: { flex: 1 },
    list: { gap: 4 },
  });
}

/**
 * Menu CSV import: the text is pasted (no file picker is installed), a dry run reports rows, what would be
 * created, what is skipped and the errors by line and column, and Apply is offered only for a clean dry run of
 * the very same text.
 */
export function MenuImportCard({ venueId, onApplied }: { venueId: string; onApplied?: () => void }) {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const [csv, setCsvText] = useState("");
  const [report, setReport] = useState<MenuImportReport | null>(null);
  const [busy, setBusy] = useState<"dry" | "apply" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** Each answer is for the text it was asked with; a newer edit or request makes older answers stale. */
  const run = useRef(0);

  const setCsv = (text: string) => {
    run.current += 1;
    setCsvText(text);
    setReport(null);
    setProblem(null);
    setBusy(null);
  };

  const send = async (dryRun: boolean) => {
    if (busy) return;
    if (csv.trim().length === 0) return setProblem(ops.csv.empty);
    if (new TextEncoder().encode(csv).length > MAX_BYTES) return setProblem(ops.csv.tooLong);
    const mine = ++run.current;
    setBusy(dryRun ? "dry" : "apply");
    setProblem(null);
    try {
      const answer = await client.adminImportMenu(venueId, csv, { dryRun });
      if (mine !== run.current) return;
      setReport(answer);
      if (!dryRun && answer.applied) onApplied?.();
    } catch (error) {
      if (mine !== run.current) return;
      setReport(null);
      setProblem(opsErrorMessage(error));
    } finally {
      if (mine === run.current) setBusy(null);
    }
  };

  const clean = report !== null && report.ok && report.dryRun;
  return (
    <Card testID="menu-import">
      <SectionTitle>{ops.csv.title}</SectionTitle>
      <Text style={s.hint}>{ops.csv.hint}</Text>
      <TextInput
        style={s.input}
        value={csv}
        onChangeText={setCsv}
        multiline
        placeholder={ops.csv.placeholder}
        placeholderTextColor={p.muted}
        accessibilityLabel={ops.csv.title}
        testID="csv-input"
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        editable={busy === null}
      />
      {problem ? <Banner kind="error" text={problem} testID="csv-problem" /> : null}
      <View style={s.buttons}>
        <View style={s.grow}>
          <Button
            label={ops.csv.dryRun}
            kind={clean ? "secondary" : "primary"}
            busy={busy === "dry"}
            disabled={busy !== null}
            onPress={() => void send(true)}
            testID="csv-dry-run"
          />
        </View>
        {clean ? (
          <View style={s.grow}>
            <Button
              label={ops.csv.apply}
              busy={busy === "apply"}
              disabled={busy !== null}
              onPress={() => void send(false)}
              testID="csv-apply"
            />
          </View>
        ) : null}
      </View>
      {report ? <ImportReport report={report} /> : null}
    </Card>
  );
}

function ImportReport({ report }: { report: MenuImportReport }) {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const failed = !report.ok || report.errors.length > 0;
  return (
    <View style={{ gap: space.sm }} testID="csv-report">
      {report.applied ? (
        <Banner
          kind="ok"
          testID="csv-applied"
          text={
            report.itemsToCreate === 0 && report.categoriesToCreate === 0
              ? ops.csv.appliedNothing
              : ops.csv.applied(report.itemsToCreate, report.categoriesToCreate)
          }
        />
      ) : failed ? (
        <Banner kind="error" text={ops.csv.withErrors} testID="csv-failed" />
      ) : (
        <Banner kind="info" text={ops.csv.dryOk} testID="csv-dry-ok" />
      )}
      <Text style={s.count} testID="csv-rows">{ops.csv.rows(report.rows)}</Text>
      <Text style={s.count} testID="csv-categories">{ops.csv.categoriesToCreate(report.categoriesToCreate)}</Text>
      <Text style={s.count} testID="csv-items">{ops.csv.itemsToCreate(report.itemsToCreate)}</Text>
      {report.skipped.length > 0 ? (
        <View style={s.list} testID="csv-skipped">
          <Text style={s.count}>{ops.csv.skippedTitle(report.skipped.length)}</Text>
          {report.skipped.map((row) => (
            <Text key={`${row.line}`} style={s.row}>
              {ops.csv.skippedRow(row.line, row.category, row.nameSq)}
            </Text>
          ))}
        </View>
      ) : null}
      {report.errors.length > 0 ? (
        <View style={s.list} testID="csv-errors">
          <Text style={s.count}>{ops.csv.errorsTitle(report.errors.length)}</Text>
          {report.errors.map((error, index) => (
            <Text key={`${error.line}:${error.column ?? ""}:${index}`} style={s.errorRow} testID={`csv-error-${index}`}>
              {ops.csv.errorRow(error.line, error.column, error.message)}
            </Text>
          ))}
          {report.errorsTruncated ? <Text style={s.hint}>{ops.csv.truncated}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}
