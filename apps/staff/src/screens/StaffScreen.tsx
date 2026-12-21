import { useMemo, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import type { Section, StaffMember, Table } from "@servision/api-client";
import { client } from "../api.ts";
import { isOwnerRole, useSession } from "../auth/AuthProvider.tsx";
import { ConnectionBanner } from "../components/ConnectionBanner.tsx";
import { LoadingView, StatusView } from "../components/StatusViews.tsx";
import { Banner, Button, Card, Chip, Field, Sheet, confirmAction } from "../components/ui.tsx";
import { errorMessage } from "../errors.ts";
import { o } from "../i18n/owner.ts";
import { t } from "../i18n/strings.ts";
import { useLive } from "../live/LiveProvider.tsx";
import { space, type, usePalette, type Palette } from "../theme.ts";
import { useRemote } from "../useRemote.ts";

const PIN_PATTERN = /^\d{4,6}$/;
const NAME_MAX = 80;

function makeStyles(p: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: p.paper },
    content: { padding: space.md, gap: space.md, paddingBottom: space.xl },
    segments: { flexDirection: "row", gap: space.sm },
    head: { flexDirection: "row", alignItems: "center", gap: space.sm },
    headMain: { flex: 1 },
    title: { fontSize: 19, fontWeight: "700", color: p.ink },
    meta: { ...type.meta, color: p.muted },
    off: { opacity: 0.6 },
    actions: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
    chips: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
    label: { ...type.meta, fontWeight: "700", color: p.muted, marginBottom: 4 },
    stale: { ...type.meta, color: p.muted, textAlign: "center" },
  });
}

/** Only digits, at most six: the PIN field never holds anything else. */
const pinDigits = (text: string) => text.replace(/\D/g, "").slice(0, 6);

function AddMemberForm({ isOwner, onSaved }: { isOwner: boolean; onSaved: () => void }) {
  const { venue } = useSession();
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const [name, setName] = useState("");
  const [role, setRole] = useState<"waiter" | "manager">("waiter");
  const [pin, setPin] = useState("");
  const [problems, setProblems] = useState<{ name?: string; pin?: string }>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const found = {
      name: name.trim().length === 0 ? o.staff.nameRequired : name.trim().length > NAME_MAX ? o.menu.nameTooLong : undefined,
      pin: PIN_PATTERN.test(pin) ? undefined : o.staff.pinInvalid,
    };
    setProblems(found);
    setFailure(null);
    if (found.name || found.pin) return;
    setSaving(true);
    try {
      await client.addStaff(venue.id, { displayName: name.trim(), role, pin });
      onSaved();
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <Field label={o.staff.name} value={name} onChangeText={setName} error={problems.name} testID="member-name" />
      {isOwner ? (
        <View>
          <Text style={s.label}>{o.staff.role}</Text>
          <View style={s.chips}>
            {(["waiter", "manager"] as const).map((r) => (
              <Chip key={r} label={t.account.role[r]} selected={role === r} onPress={() => setRole(r)} testID={`role-${r}`} />
            ))}
          </View>
        </View>
      ) : null}
      <Field
        label={`${o.staff.pin} (${o.staff.pinHint})`}
        value={pin}
        onChangeText={(text) => setPin(pinDigits(text))}
        keyboardType="number-pad"
        maxLength={6}
        error={problems.pin}
        testID="member-pin"
      />
      {failure ? <Banner kind="error" text={failure} testID="form-error" /> : null}
      <Button label={saving ? o.common.saving : o.common.save} busy={saving} onPress={() => void save()} testID="member-save" />
    </>
  );
}

function PinForm({ member, onSaved }: { member: StaffMember; onSaved: () => void }) {
  const { venue } = useSession();
  const [pin, setPin] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    const invalid = PIN_PATTERN.test(pin) ? null : o.staff.pinInvalid;
    setProblem(invalid);
    setFailure(null);
    if (invalid) return;
    setSaving(true);
    try {
      await client.setStaffPin(venue.id, member.userId, pin);
      onSaved();
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <Field
        label={`${o.staff.pin} (${o.staff.pinHint})`}
        value={pin}
        onChangeText={(text) => setPin(pinDigits(text))}
        keyboardType="number-pad"
        maxLength={6}
        error={problem}
        testID="pin-input"
      />
      {failure ? <Banner kind="error" text={failure} testID="form-error" /> : null}
      <Button label={saving ? o.common.saving : o.common.save} busy={saving} onPress={() => void save()} testID="pin-save" />
    </>
  );
}

function SectionForm(props: { section: Section | null; members: StaffMember[]; tables: Table[]; onSaved: () => void }) {
  const { venue } = useSession();
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const { section } = props;
  const [name, setName] = useState(section?.name ?? "");
  const [userId, setUserId] = useState<string | null>(section?.userId ?? null);
  const [tableIds, setTableIds] = useState<string[]>(section?.tableIds ?? []);
  const [problem, setProblem] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const assignable = props.members.filter((m) => !m.disabled && m.role !== "owner");

  const toggle = (id: string) => setTableIds((now) => (now.includes(id) ? now.filter((x) => x !== id) : [...now, id]));
  const save = async () => {
    const trimmed = name.trim();
    const invalid = trimmed.length === 0 ? o.staff.nameRequired : trimmed.length > NAME_MAX ? o.menu.nameTooLong : null;
    setProblem(invalid);
    setFailure(null);
    if (invalid) return;
    setSaving(true);
    try {
      const input = { name: trimmed, userId, tableIds };
      if (section) await client.updateSection(venue.id, section.id, input);
      else await client.createSection(venue.id, input);
      props.onSaved();
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };
  const remove = () => {
    if (!section) return;
    confirmAction({
      title: o.staff.deleteSectionTitle(section.name),
      message: o.staff.deleteSectionBody,
      confirmLabel: o.common.delete,
      onConfirm: async () => {
        try {
          await client.deleteSection(venue.id, section.id);
          props.onSaved();
        } catch (error) {
          setFailure(errorMessage(error));
        }
      },
    });
  };
  return (
    <>
      <Field label={o.staff.sectionName} value={name} onChangeText={setName} error={problem} testID="section-name" />
      <View>
        <Text style={s.label}>{o.staff.sectionWaiter}</Text>
        <View style={s.chips}>
          <Chip label={o.staff.noWaiter} selected={userId === null} onPress={() => setUserId(null)} testID="section-waiter-none" />
          {assignable.map((m) => (
            <Chip
              key={m.userId}
              label={m.displayName}
              selected={userId === m.userId}
              onPress={() => setUserId(m.userId)}
              testID={`section-waiter-${m.userId}`}
            />
          ))}
        </View>
      </View>
      <View>
        <Text style={s.label}>{o.staff.sectionTables}</Text>
        <View style={s.chips}>
          {props.tables.map((table) => (
            <Chip
              key={table.id}
              label={table.name}
              selected={tableIds.includes(table.id)}
              onPress={() => toggle(table.id)}
              testID={`section-table-${table.id}`}
            />
          ))}
        </View>
      </View>
      {failure ? <Banner kind="error" text={failure} testID="form-error" /> : null}
      <Button label={saving ? o.common.saving : o.common.save} busy={saving} onPress={() => void save()} testID="section-save" />
      {section ? <Button label={o.common.delete} kind="danger" onPress={remove} testID="section-delete" /> : null}
    </>
  );
}

type Editor =
  | { kind: "add-member" }
  | { kind: "pin"; member: StaffMember }
  | { kind: "section"; section: Section | null };

/**
 * Staff: the members (add a waiter or, for the owner, a manager; change a PIN; disable) and the sections that
 * group tables for a waiter. A manager can manage waiters only; managers and owners are the owner's to change,
 * and an owner row is never changed here.
 */
export default function StaffScreen() {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const { venue } = useSession();
  const isOwner = isOwnerRole(venue.role);
  const { tables } = useLive();
  const data = useRemote(async () => {
    const [members, sections] = await Promise.all([client.listStaff(venue.id), client.listSections(venue.id)]);
    return { members, sections };
  });
  const [tab, setTab] = useState<"members" | "sections">("members");
  const [editor, setEditor] = useState<Editor | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  if (data.status === "loading") return <LoadingView testID="staff-loading" label={o.common.loading} />;
  if (data.status === "error" || !data.data) {
    return (
      <View style={s.screen}>
        <StatusView
          testID="staff-error"
          title={o.common.errorTitle}
          hint={o.common.errorHint}
          actionLabel={o.common.retry}
          onAction={() => void data.retry()}
        />
      </View>
    );
  }
  const { members, sections } = data.data;
  const saved = () => {
    setEditor(null);
    void data.reload();
  };
  const canManage = (m: StaffMember) => m.role !== "owner" && !m.disabled && (isOwner || m.role === "waiter");
  const disable = (m: StaffMember) =>
    confirmAction({
      title: o.staff.disableTitle(m.displayName),
      message: o.staff.disableBody,
      confirmLabel: o.staff.disable,
      onConfirm: async () => {
        setFailure(null);
        try {
          await client.disableStaff(venue.id, m.userId);
        } catch (error) {
          setFailure(errorMessage(error));
        }
        await data.reload();
      },
    });
  const sheetTitle =
    editor?.kind === "add-member"
      ? o.staff.addMember
      : editor?.kind === "pin"
        ? o.staff.newPinFor(editor.member.displayName)
        : editor?.section
          ? o.staff.editSection
          : o.staff.newSection;

  return (
    <View style={s.screen}>
      <ConnectionBanner />
      <ScrollView
        contentContainerStyle={s.content}
        refreshControl={
          <RefreshControl refreshing={data.refreshing} onRefresh={() => void data.refresh()} tintColor={p.brand} />
        }
      >
        {data.stale ? <Text style={s.stale}>{o.common.refreshFailed}</Text> : null}
        <View style={s.segments}>
          <Chip label={o.staff.members} selected={tab === "members"} onPress={() => setTab("members")} testID="tab-members" />
          <Chip label={o.staff.sections} selected={tab === "sections"} onPress={() => setTab("sections")} testID="tab-sections" />
        </View>
        {failure ? <Banner kind="error" text={failure} testID="staff-failure" /> : null}

        {tab === "members" ? (
          <>
            <Button label={o.staff.addMember} kind="secondary" onPress={() => setEditor({ kind: "add-member" })} testID="add-member" />
            {members.length === 0 ? <StatusView testID="members-empty" title={o.staff.membersEmpty} /> : null}
            {members.map((m) => (
              <Card key={m.userId} testID={`member-${m.userId}`}>
                <View style={[s.head, m.disabled && s.off]}>
                  <View style={s.headMain}>
                    <Text style={s.title}>{m.displayName}</Text>
                    <Text style={s.meta}>
                      {[t.account.role[m.role], m.disabled ? o.staff.disabled : !m.hasPin && m.role !== "owner" ? o.staff.noPin : null]
                        .filter(Boolean)
                        .join(" · ")}
                    </Text>
                  </View>
                </View>
                {canManage(m) ? (
                  <View style={s.actions}>
                    <Button
                      label={o.staff.resetPin}
                      accessibilityLabel={`${o.staff.resetPin}: ${m.displayName}`}
                      kind="secondary"
                      small
                      onPress={() => setEditor({ kind: "pin", member: m })}
                      testID={`reset-pin-${m.userId}`}
                    />
                    <Button
                      label={o.staff.disable}
                      accessibilityLabel={`${o.staff.disable}: ${m.displayName}`}
                      kind="danger"
                      small
                      onPress={() => disable(m)}
                      testID={`disable-${m.userId}`}
                    />
                  </View>
                ) : m.role === "manager" && !m.disabled && !isOwner ? (
                  <Text style={s.meta} testID={`owner-only-${m.userId}`}>{o.common.ownerOnly}</Text>
                ) : null}
              </Card>
            ))}
          </>
        ) : (
          <>
            <Button label={o.staff.addSection} kind="secondary" onPress={() => setEditor({ kind: "section", section: null })} testID="add-section" />
            {sections.length === 0 ? <StatusView testID="sections-empty" title={o.staff.sectionsEmpty} /> : null}
            {sections.map((section) => (
              <Card key={section.id} testID={`section-${section.id}`}>
                <View style={s.head}>
                  <View style={s.headMain}>
                    <Text style={s.title}>{section.name}</Text>
                    <Text style={s.meta}>
                      {section.userName ?? o.staff.unassigned} · {o.staff.tablesCount(section.tableIds.length)}
                    </Text>
                  </View>
                  <Button
                    label={o.common.edit}
                    accessibilityLabel={`${o.staff.editSection}: ${section.name}`}
                    kind="secondary"
                    small
                    onPress={() => setEditor({ kind: "section", section })}
                    testID={`edit-section-${section.id}`}
                  />
                </View>
              </Card>
            ))}
          </>
        )}
      </ScrollView>

      <Sheet visible={editor !== null} title={sheetTitle} onClose={() => setEditor(null)} testID="staff-sheet">
        {editor?.kind === "add-member" ? <AddMemberForm isOwner={isOwner} onSaved={saved} /> : null}
        {editor?.kind === "pin" ? <PinForm key={editor.member.userId} member={editor.member} onSaved={saved} /> : null}
        {editor?.kind === "section" ? (
          <SectionForm
            key={editor.section?.id ?? "new"}
            section={editor.section}
            members={members}
            tables={tables}
            onSaved={saved}
          />
        ) : null}
      </Sheet>
    </View>
  );
}
