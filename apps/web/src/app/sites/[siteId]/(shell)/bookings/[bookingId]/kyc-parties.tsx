"use client";

import {
  ADDRESS_MAX_LENGTH,
  ageOn,
  isMinorOn,
  NOMINEES_MAX,
  nomineeProblem,
  PERSON_NAME_MAX_LENGTH,
  RELATIONS,
  type Relation,
} from "@site-saathi/api/modules/kyc/rules";
import { formatDate, formatPhone, indiaDateKey } from "@site-saathi/i18n/format";
import { Alert, AlertAction, AlertDescription } from "@site-saathi/ui/components/alert";
import { Button } from "@site-saathi/ui/components/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@site-saathi/ui/components/card";
import { DateInput } from "@site-saathi/ui/components/date-input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@site-saathi/ui/components/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@site-saathi/ui/components/field";
import { Input } from "@site-saathi/ui/components/input";
import { PhoneInput } from "@site-saathi/ui/components/phone-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@site-saathi/ui/components/select";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@site-saathi/ui/components/sheet";
import { toast } from "@site-saathi/ui/components/sonner";
import { Textarea } from "@site-saathi/ui/components/textarea";
import { useMutation } from "@tanstack/react-query";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CircleAlertIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  UserPlusIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";

import { RELATION_KEYS } from "@/i18n/kyc-keys";
import { useTRPC } from "@/utils/trpc";

import type { BookingKyc } from "./kyc-section";
import { useRefreshKyc } from "./use-refresh-kyc";

type CoApplicant = NonNullable<BookingKyc["coApplicant"]>;
type Nominee = BookingKyc["nominees"][number];

const MOBILE = /^[6-9][0-9]{9}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const describedBy = (...ids: (string | null | false | undefined)[]) => ids.filter(Boolean).join(" ") || undefined;

/** A relation picker; the server keeps the same eight values (the database's `Relation` enum). */
function RelationSelect({
  id,
  value,
  onChange,
  placeholder,
  invalid,
  describedById,
}: {
  id: string;
  value: Relation | null;
  onChange: (relation: Relation) => void;
  placeholder: string;
  invalid: boolean;
  describedById?: string;
}) {
  const t = useTranslations("kyc");
  return (
    <Select value={value} onValueChange={(next) => (next ? onChange(next as Relation) : undefined)}>
      <SelectTrigger id={id} className="w-full" aria-invalid={invalid || undefined} aria-describedby={describedById}>
        <SelectValue>{value ? t(RELATION_KEYS[value]) : placeholder}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {RELATIONS.map((relation) => (
          <SelectItem key={relation} value={relation}>
            {t(RELATION_KEYS[relation])}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * The co applicant's details (spec 0017, AC-12): name, mobile, optional email, address, and relation to the buyer,
 * as a description list on their card.
 */
export function CoApplicantDetails({ coApplicant }: { coApplicant: CoApplicant }) {
  const t = useTranslations("kyc");
  const rows: [string, React.ReactNode][] = [
    [t("coApplicant.name"), coApplicant.name],
    [t("coApplicant.relation"), t(RELATION_KEYS[coApplicant.relation])],
    [
      t("coApplicant.mobile"),
      <span key="m" className="tabular-nums">
        {formatPhone(coApplicant.mobile)}
      </span>,
    ],
  ];
  if (coApplicant.email) rows.push([t("coApplicant.email"), coApplicant.email]);
  return (
    <dl className="flex flex-col divide-y rounded-lg border px-3">
      {rows.map(([label, value]) => (
        <div key={label} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-1.5">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="text-right text-heading">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The co applicant's Edit details and Remove, under their card (AC-12). */
export function CoApplicantActions({
  siteId,
  bookingId,
  coApplicant,
  partiesVersion,
}: {
  siteId: string;
  bookingId: string;
  coApplicant: CoApplicant;
  partiesVersion: number;
}) {
  const t = useTranslations("kyc.coApplicant");
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
        <PencilIcon data-icon="inline-start" aria-hidden="true" />
        {t("edit")} <span className="sr-only">{t("editFor")}</span>
      </Button>
      <Button variant="ghost" size="sm" onClick={() => setRemoving(true)}>
        <Trash2Icon data-icon="inline-start" aria-hidden="true" />
        {t("remove")} <span className="sr-only">{t("removeFor")}</span>
      </Button>
      <CoApplicantSheet
        siteId={siteId}
        bookingId={bookingId}
        coApplicant={coApplicant}
        partiesVersion={partiesVersion}
        open={editing}
        onOpenChange={setEditing}
      />
      <RemoveCoApplicantDialog
        siteId={siteId}
        bookingId={bookingId}
        name={coApplicant.name}
        partiesVersion={partiesVersion}
        open={removing}
        onOpenChange={setRemoving}
      />
    </div>
  );
}

/** The card shown while the booking has no co applicant, with Add co applicant for those who may (AC-12). */
export function NoCoApplicantCard({
  siteId,
  bookingId,
  partiesVersion,
  canEdit,
}: {
  siteId: string;
  bookingId: string;
  partiesVersion: number;
  canEdit: boolean;
}) {
  const t = useTranslations("kyc.coApplicant");
  const [adding, setAdding] = useState(false);
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h3>{t("title")}</h3>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("none")}</p>
        {canEdit ? (
          <Button variant="outline" onClick={() => setAdding(true)}>
            <UserPlusIcon data-icon="inline-start" aria-hidden="true" />
            {t("add")}
          </Button>
        ) : null}
      </CardContent>
      {canEdit ? (
        <CoApplicantSheet
          siteId={siteId}
          bookingId={bookingId}
          coApplicant={null}
          partiesVersion={partiesVersion}
          open={adding}
          onOpenChange={setAdding}
        />
      ) : null}
    </Card>
  );
}

type CoApplicantDraft = { name: string; mobile: string; email: string; address: string; relation: Relation | null };

/** Add a co applicant, or change the live one's details (AC-12, AC-14). */
function CoApplicantSheet({
  siteId,
  bookingId,
  coApplicant,
  partiesVersion,
  open,
  onOpenChange,
}: {
  siteId: string;
  bookingId: string;
  coApplicant: CoApplicant | null;
  partiesVersion: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("kyc.coApplicant");
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent closeLabel={t("close")} className="md:max-w-lg">
        <SheetHeader>
          <SheetTitle>{coApplicant ? t("sheetTitleEdit") : t("sheetTitleAdd")}</SheetTitle>
          <SheetDescription>{t("sheetDescription")}</SheetDescription>
        </SheetHeader>
        <CoApplicantForm
          siteId={siteId}
          bookingId={bookingId}
          coApplicant={coApplicant}
          partiesVersion={partiesVersion}
          onDone={() => onOpenChange(false)}
        />
      </SheetContent>
    </Sheet>
  );
}

function CoApplicantForm({
  siteId,
  bookingId,
  coApplicant,
  partiesVersion,
  onDone,
}: {
  siteId: string;
  bookingId: string;
  coApplicant: CoApplicant | null;
  partiesVersion: number;
  onDone: () => void;
}) {
  const t = useTranslations("kyc.coApplicant");
  const trpc = useTRPC();
  const refresh = useRefreshKyc(siteId, { bookingId });
  const id = useId();
  const [draft, setDraft] = useState<CoApplicantDraft>({
    name: coApplicant?.name ?? "",
    mobile: coApplicant?.mobile ?? "",
    email: coApplicant?.email ?? "",
    address: coApplicant?.address ?? "",
    relation: coApplicant?.relation ?? null,
  });
  const [submitted, setSubmitted] = useState(false);
  const [stale, setStale] = useState(false);
  const save = useMutation(trpc.kyc.saveCoApplicant.mutationOptions());

  const problems = {
    name: draft.name.trim() === "" ? t("nameRequired") : null,
    mobile: MOBILE.test(draft.mobile) ? null : t("mobileInvalid"),
    email: draft.email.trim() === "" || EMAIL.test(draft.email.trim()) ? null : t("emailInvalid"),
    relation: draft.relation ? null : t("relationRequired"),
  };
  const shown = (field: keyof typeof problems) => (submitted ? problems[field] : null);

  const submit = () => {
    setSubmitted(true);
    setStale(false);
    const first = (["name", "mobile", "email", "relation"] as const).find((field) => problems[field] !== null);
    if (first || !draft.relation) {
      document.getElementById(`${id}-${first ?? "relation"}`)?.focus();
      return;
    }
    save.mutate(
      {
        siteId,
        bookingId,
        expectedPartiesVersion: partiesVersion,
        name: draft.name.trim(),
        mobile: draft.mobile,
        email: draft.email.trim() || null,
        address: draft.address.trim() || null,
        relation: draft.relation,
      },
      {
        onSuccess: (result) => {
          if (result.outcome === "stale") {
            setStale(true);
            return;
          }
          toast.success(t("saved"));
          void refresh();
          onDone();
        },
        onError: () => toast.error(t("failedSave"), { action: { label: t("reload"), onClick: submit } }),
      },
    );
  };

  const invalid = (field: keyof typeof problems) => ({
    "aria-invalid": shown(field) ? true : undefined,
    "aria-describedby": shown(field) ? `${id}-${field}-error` : undefined,
  });

  return (
    <>
      <SheetBody className="pb-6">
        <form
          id={`${id}-form`}
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          {stale ? (
            <Alert variant="destructive" role="alert" className="mb-4">
              <CircleAlertIcon aria-hidden="true" />
              <AlertDescription>{t("stale")}</AlertDescription>
              <AlertAction>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    void refresh();
                    onDone();
                  }}
                >
                  {t("reload")}
                </Button>
              </AlertAction>
            </Alert>
          ) : null}
          <FieldGroup>
            <Field data-invalid={shown("name") ? true : undefined}>
              <FieldLabel htmlFor={`${id}-name`} required>
                {t("name")}
              </FieldLabel>
              <Input
                id={`${id}-name`}
                required
                maxLength={PERSON_NAME_MAX_LENGTH}
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                {...invalid("name")}
              />
              {shown("name") ? <FieldError id={`${id}-name-error`}>{shown("name")}</FieldError> : null}
            </Field>
            <Field data-invalid={shown("relation") ? true : undefined}>
              <FieldLabel htmlFor={`${id}-relation`} required>
                {t("relation")}
              </FieldLabel>
              <RelationSelect
                id={`${id}-relation`}
                value={draft.relation}
                onChange={(relation) => setDraft({ ...draft, relation })}
                placeholder={t("relationPlaceholder")}
                invalid={Boolean(shown("relation"))}
                describedById={shown("relation") ? `${id}-relation-error` : undefined}
              />
              {shown("relation") ? <FieldError id={`${id}-relation-error`}>{shown("relation")}</FieldError> : null}
            </Field>
            <Field data-invalid={shown("mobile") ? true : undefined}>
              <FieldLabel htmlFor={`${id}-mobile`} required>
                {t("mobile")}
              </FieldLabel>
              <PhoneInput
                id={`${id}-mobile`}
                required
                value={draft.mobile}
                onValueChange={(mobile) => setDraft({ ...draft, mobile })}
                {...invalid("mobile")}
              />
              {shown("mobile") ? <FieldError id={`${id}-mobile-error`}>{shown("mobile")}</FieldError> : null}
            </Field>
            <Field data-invalid={shown("email") ? true : undefined}>
              <FieldLabel htmlFor={`${id}-email`}>{t("emailOptional")}</FieldLabel>
              <Input
                id={`${id}-email`}
                type="email"
                maxLength={254}
                value={draft.email}
                onChange={(event) => setDraft({ ...draft, email: event.target.value })}
                {...invalid("email")}
              />
              {shown("email") ? <FieldError id={`${id}-email-error`}>{shown("email")}</FieldError> : null}
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-address`}>{t("address")}</FieldLabel>
              <Textarea
                id={`${id}-address`}
                maxLength={ADDRESS_MAX_LENGTH}
                className="min-h-20"
                value={draft.address}
                onChange={(event) => setDraft({ ...draft, address: event.target.value })}
                aria-describedby={`${id}-address-hint`}
              />
              <FieldDescription id={`${id}-address-hint`}>{t("addressHint")}</FieldDescription>
            </Field>
          </FieldGroup>
        </form>
      </SheetBody>
      <SheetFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          {t("cancel")}
        </Button>
        <Button type="submit" form={`${id}-form`} loading={save.isPending}>
          {save.isPending ? t("saving") : t("save")}
        </Button>
      </SheetFooter>
    </>
  );
}

/** Remove the co applicant behind a confirm (AC-12): their KYC record stays, out of view, for #42. */
function RemoveCoApplicantDialog({
  siteId,
  bookingId,
  name,
  partiesVersion,
  open,
  onOpenChange,
}: {
  siteId: string;
  bookingId: string;
  name: string;
  partiesVersion: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("kyc.coApplicant");
  const trpc = useTRPC();
  const refresh = useRefreshKyc(siteId, { bookingId });
  const remove = useMutation(trpc.kyc.removeCoApplicant.mutationOptions());
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent closeLabel={t("close")}>
        <DialogHeader>
          <DialogTitle>{t("removeTitle")}</DialogTitle>
          <DialogDescription>{t("removeBody", { name })}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("cancel")}
          </Button>
          <Button
            type="button"
            variant="destructive"
            loading={remove.isPending}
            onClick={() =>
              remove.mutate(
                { siteId, bookingId, expectedPartiesVersion: partiesVersion },
                {
                  onSuccess: (result) => {
                    void refresh();
                    onOpenChange(false);
                    if (result.outcome === "removed") toast.success(t("removed"));
                    else toast.error(result.outcome === "stale" ? t("stale") : t("noneAny"));
                  },
                  onError: () => toast.error(t("failedRemove")),
                },
              )
            }
          >
            {remove.isPending ? t("removing") : t("removeConfirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The booking's nominees (AC-13): each one's name, relation, age, and share, and Edit nominees. */
export function NomineesCard({
  siteId,
  bookingId,
  nominees,
  partiesVersion,
  canEdit,
}: {
  siteId: string;
  bookingId: string;
  nominees: Nominee[];
  partiesVersion: number;
  canEdit: boolean;
}) {
  const t = useTranslations("kyc");
  const [editing, setEditing] = useState(false);
  const today = indiaDateKey(new Date());
  return (
    <Card className="lg:col-span-2">
      <CardHeader>
        <CardTitle>
          <h3>{t("nominees.title")}</h3>
        </CardTitle>
        {canEdit ? (
          <CardAction>
            <Button variant="outline" onClick={() => setEditing(true)}>
              <PencilIcon data-icon="inline-start" aria-hidden="true" />
              {nominees.length === 0 ? t("nominees.add") : t("nominees.edit")}
            </Button>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent>
        {nominees.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("nominees.none")}</p>
        ) : (
          <ol className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {nominees.map((nominee) => (
              <li key={nominee.id} className="flex flex-col gap-1 rounded-lg border px-3 py-2">
                <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <span className="font-semibold text-heading">{nominee.name}</span>
                  <span className="text-sm font-semibold tabular-nums text-heading">
                    {t("nominees.shareOf", { share: nominee.sharePercent })}
                  </span>
                </span>
                <span className="text-sm text-muted-foreground">
                  {t("nominees.details", {
                    relation: t(RELATION_KEYS[nominee.relation]),
                    age: ageOn(nominee.dateOfBirth, today),
                  })}
                </span>
                {nominee.guardianName ? (
                  <span className="text-sm text-muted-foreground">
                    {t("nominees.guardian", { name: nominee.guardianName })}
                  </span>
                ) : null}
              </li>
            ))}
          </ol>
        )}
      </CardContent>
      {canEdit ? (
        <NomineesSheet
          siteId={siteId}
          bookingId={bookingId}
          nominees={nominees}
          partiesVersion={partiesVersion}
          open={editing}
          onOpenChange={setEditing}
        />
      ) : null}
    </Card>
  );
}

type NomineeRow = {
  key: string;
  id?: string;
  name: string;
  relation: Relation | null;
  dateOfBirth: string;
  share: string;
  guardianName: string;
  mobile: string;
  address: string;
};

type RowProblems = Partial<Record<"name" | "relation" | "dateOfBirth" | "share" | "guardianName" | "mobile", string>>;

function rowOf(nominee: Nominee): NomineeRow {
  return {
    key: nominee.id,
    id: nominee.id,
    name: nominee.name,
    relation: nominee.relation,
    dateOfBirth: nominee.dateOfBirth,
    share: String(nominee.sharePercent),
    guardianName: nominee.guardianName ?? "",
    mobile: nominee.mobile ?? "",
    address: nominee.address ?? "",
  };
}

const shareOf = (row: NomineeRow) => (/^[0-9]{1,3}$/.test(row.share.trim()) ? Number(row.share.trim()) : NaN);

function NomineesSheet({
  siteId,
  bookingId,
  nominees,
  partiesVersion,
  open,
  onOpenChange,
}: {
  siteId: string;
  bookingId: string;
  nominees: Nominee[];
  partiesVersion: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("kyc.nominees");
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent closeLabel={t("close")} className="md:max-w-2xl">
        <SheetHeader>
          <SheetTitle>{t("sheetTitle")}</SheetTitle>
          <SheetDescription>{t("sheetDescription")}</SheetDescription>
        </SheetHeader>
        <NomineesForm
          siteId={siteId}
          bookingId={bookingId}
          nominees={nominees}
          partiesVersion={partiesVersion}
          onDone={() => onOpenChange(false)}
        />
      </SheetContent>
    </Sheet>
  );
}

/**
 * The Nominees sheet (AC-13): up to 4 rows, moved up and down freely, a guardian field once a date makes the nominee
 * under 18 today, and a running total that must reach exactly 100%. The same `nomineeProblem` the server runs decides
 * what is wrong; the server's answer wins.
 */
function NomineesForm({
  siteId,
  bookingId,
  nominees,
  partiesVersion,
  onDone,
}: {
  siteId: string;
  bookingId: string;
  nominees: Nominee[];
  partiesVersion: number;
  onDone: () => void;
}) {
  const t = useTranslations("kyc.nominees");
  const trpc = useTRPC();
  const refresh = useRefreshKyc(siteId, { bookingId });
  const id = useId();
  const today = indiaDateKey(new Date());
  const [rows, setRows] = useState<NomineeRow[]>(() => nominees.map(rowOf));
  const [submitted, setSubmitted] = useState(false);
  const [failure, setFailure] = useState<{ text: string; reload: boolean } | null>(null);
  const save = useMutation(trpc.kyc.saveNominees.mutationOptions());

  // After a row is added, moved, or removed, focus goes where the handler said, a render later.
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    const target = focusNext.current;
    if (!target) return;
    focusNext.current = null;
    document.getElementById(target)?.focus();
  });

  const fieldId = (key: string, field: string) => `${id}-${key}-${field}`;
  const total = rows.reduce((sum, row) => sum + (Number.isNaN(shareOf(row)) ? 0 : shareOf(row)), 0);

  const problemsOf = (row: NomineeRow): RowProblems => {
    const problems: RowProblems = {};
    if (row.name.trim() === "") problems.name = t("problems.nameRequired");
    if (!row.relation) problems.relation = t("problems.relationRequired");
    if (row.dateOfBirth === "") problems.dateOfBirth = t("problems.dateRequired");
    else if (row.dateOfBirth > today) problems.dateOfBirth = t("problems.dateFuture");
    const share = shareOf(row);
    if (Number.isNaN(share) || share < 1 || share > 100) problems.share = t("problems.shareRange");
    const minor = row.dateOfBirth !== "" && row.dateOfBirth <= today && isMinorOn(row.dateOfBirth, today);
    if (minor && row.guardianName.trim() === "") problems.guardianName = t("problems.guardianRequired");
    if (row.mobile !== "" && !MOBILE.test(row.mobile)) problems.mobile = t("problems.mobileInvalid");
    return problems;
  };
  const allProblems = rows.map(problemsOf);
  const shown = (index: number) => (submitted ? (allProblems[index] ?? {}) : {});

  const change = (key: string, patch: Partial<NomineeRow>) =>
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const add = () => {
    const key = crypto.randomUUID();
    focusNext.current = fieldId(key, "name");
    setRows((current) => [
      ...current,
      { key, name: "", relation: null, dateOfBirth: "", share: "", guardianName: "", mobile: "", address: "" },
    ]);
  };
  const move = (index: number, by: -1 | 1) => {
    const target = index + by;
    const moved = rows[index];
    if (!moved || target < 0 || target >= rows.length) return;
    focusNext.current = fieldId(moved.key, by < 0 ? "up" : "down");
    setRows((current) => {
      const next = [...current];
      [next[index], next[target]] = [next[target]!, next[index]!];
      return next;
    });
  };
  const remove = (index: number) => {
    const after = rows[index + 1] ?? rows[index - 1];
    focusNext.current = after ? fieldId(after.key, "name") : `${id}-add`;
    setRows((current) => current.filter((_, at) => at !== index));
  };

  const submit = () => {
    setSubmitted(true);
    setFailure(null);
    const firstRow = allProblems.findIndex((problems) => Object.keys(problems).length > 0);
    if (firstRow >= 0) {
      const field = Object.keys(allProblems[firstRow]!)[0]!;
      document.getElementById(fieldId(rows[firstRow]!.key, field))?.focus();
      return;
    }
    const drafts = rows.map((row) => ({
      ...(row.id ? { id: row.id } : {}),
      name: row.name.trim(),
      relation: row.relation!,
      dateOfBirth: row.dateOfBirth,
      sharePercent: shareOf(row),
      guardianName: row.guardianName.trim() || null,
      mobile: row.mobile || null,
      address: row.address.trim() || null,
    }));
    const problem = nomineeProblem(drafts, today);
    if (problem?.kind === "shares_not_100") {
      document.getElementById(`${id}-total`)?.focus();
      return;
    }
    save.mutate(
      { siteId, bookingId, expectedPartiesVersion: partiesVersion, nominees: drafts },
      {
        onSuccess: (result) => {
          switch (result.outcome) {
            case "saved":
              toast.success(t("saved"));
              void refresh();
              onDone();
              return;
            case "stale":
              setFailure({ text: t("stale"), reload: true });
              return;
            case "shares_not_100":
              setFailure({ text: t("problems.sharesNot100"), reload: false });
              return;
            case "guardian_required":
              // The server's today can be a day past this device's; its answer names the row.
              setFailure({ text: t("guardianNeeded", { n: result.index + 1 }), reload: false });
          }
        },
        onError: () => toast.error(t("failedSave")),
      },
    );
  };

  const totalOff = rows.length > 0 && total !== 100;
  return (
    <>
      <SheetBody className="pb-6">
        <form
          id={`${id}-form`}
          noValidate
          className="flex flex-col gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          {failure ? (
            <Alert variant="destructive" role="alert">
              <CircleAlertIcon aria-hidden="true" />
              <AlertDescription>{failure.text}</AlertDescription>
              {failure.reload ? (
                <AlertAction>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      void refresh();
                      onDone();
                    }}
                  >
                    {t("reload")}
                  </Button>
                </AlertAction>
              ) : null}
            </Alert>
          ) : null}
          {rows.length === 0 ? <p className="text-sm text-muted-foreground">{t("empty")}</p> : null}
          <ol className="flex flex-col gap-4">
            {rows.map((row, index) => {
              const problems = shown(index);
              const minor = row.dateOfBirth !== "" && row.dateOfBirth <= today && isMinorOn(row.dateOfBirth, today);
              const rowFor = t("rowFor", { n: index + 1 });
              const field = (name: keyof RowProblems) => ({
                id: fieldId(row.key, name),
                "aria-invalid": problems[name] ? true : undefined,
                "aria-describedby": problems[name] ? `${fieldId(row.key, name)}-error` : undefined,
              });
              const error = (name: keyof RowProblems) =>
                problems[name] ? (
                  <FieldError id={`${fieldId(row.key, name)}-error`}>{problems[name]}</FieldError>
                ) : null;
              return (
                <li key={row.key} className="flex flex-col gap-4 rounded-xl border p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-semibold text-heading">{t("heading", { n: index + 1 })}</h3>
                    <div className="flex flex-wrap gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        id={fieldId(row.key, "up")}
                        disabled={index === 0}
                        onClick={() => move(index, -1)}
                      >
                        <ArrowUpIcon data-icon="inline-start" aria-hidden="true" />
                        {t("moveUp")} <span className="sr-only">{rowFor}</span>
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        id={fieldId(row.key, "down")}
                        disabled={index === rows.length - 1}
                        onClick={() => move(index, 1)}
                      >
                        <ArrowDownIcon data-icon="inline-start" aria-hidden="true" />
                        {t("moveDown")} <span className="sr-only">{rowFor}</span>
                      </Button>
                      <Button type="button" variant="ghost" size="sm" onClick={() => remove(index)}>
                        <Trash2Icon data-icon="inline-start" aria-hidden="true" />
                        {t("remove")} <span className="sr-only">{rowFor}</span>
                      </Button>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <Field data-invalid={problems.name ? true : undefined}>
                      <FieldLabel htmlFor={fieldId(row.key, "name")} required>
                        {t("name")}
                      </FieldLabel>
                      <Input
                        {...field("name")}
                        required
                        maxLength={PERSON_NAME_MAX_LENGTH}
                        value={row.name}
                        onChange={(event) => change(row.key, { name: event.target.value })}
                      />
                      {error("name")}
                    </Field>
                    <Field data-invalid={problems.relation ? true : undefined}>
                      <FieldLabel htmlFor={fieldId(row.key, "relation")} required>
                        {t("relation")}
                      </FieldLabel>
                      <RelationSelect
                        id={fieldId(row.key, "relation")}
                        value={row.relation}
                        onChange={(relation) => change(row.key, { relation })}
                        placeholder={t("relationPlaceholder")}
                        invalid={Boolean(problems.relation)}
                        describedById={problems.relation ? `${fieldId(row.key, "relation")}-error` : undefined}
                      />
                      {error("relation")}
                    </Field>
                    <Field data-invalid={problems.dateOfBirth ? true : undefined}>
                      <FieldLabel
                        id={`${fieldId(row.key, "dateOfBirth")}-label`}
                        htmlFor={fieldId(row.key, "dateOfBirth")}
                        required
                      >
                        {t("dateOfBirth")}
                      </FieldLabel>
                      <DateInput
                        id={fieldId(row.key, "dateOfBirth")}
                        labelId={`${fieldId(row.key, "dateOfBirth")}-label`}
                        required
                        value={row.dateOfBirth}
                        onValueChange={(value) => change(row.key, { dateOfBirth: value ?? "" })}
                        placeholder={t("datePlaceholder")}
                        formatValue={formatDate}
                        max={today}
                        aria-invalid={problems.dateOfBirth ? true : undefined}
                        aria-describedby={problems.dateOfBirth ? `${fieldId(row.key, "dateOfBirth")}-error` : undefined}
                      />
                      {error("dateOfBirth")}
                    </Field>
                    <Field data-invalid={problems.share ? true : undefined}>
                      <FieldLabel htmlFor={fieldId(row.key, "share")} required>
                        {t("share")}
                      </FieldLabel>
                      <Input
                        {...field("share")}
                        required
                        inputMode="numeric"
                        maxLength={3}
                        className="tabular-nums"
                        value={row.share}
                        onChange={(event) => change(row.key, { share: event.target.value.replace(/[^0-9]/g, "") })}
                      />
                      {error("share")}
                    </Field>
                    {minor ? (
                      <Field data-invalid={problems.guardianName ? true : undefined} className="sm:col-span-2">
                        <FieldLabel htmlFor={fieldId(row.key, "guardianName")} required>
                          {t("guardianName")}
                        </FieldLabel>
                        <Input
                          {...field("guardianName")}
                          required
                          maxLength={PERSON_NAME_MAX_LENGTH}
                          value={row.guardianName}
                          onChange={(event) => change(row.key, { guardianName: event.target.value })}
                          aria-describedby={describedBy(
                            `${fieldId(row.key, "guardianName")}-hint`,
                            problems.guardianName && `${fieldId(row.key, "guardianName")}-error`,
                          )}
                        />
                        <FieldDescription id={`${fieldId(row.key, "guardianName")}-hint`}>
                          {t("guardianHint")}
                        </FieldDescription>
                        {error("guardianName")}
                      </Field>
                    ) : null}
                    <Field data-invalid={problems.mobile ? true : undefined}>
                      <FieldLabel htmlFor={fieldId(row.key, "mobile")}>{t("mobile")}</FieldLabel>
                      <PhoneInput
                        {...field("mobile")}
                        value={row.mobile}
                        onValueChange={(mobile) => change(row.key, { mobile })}
                      />
                      {error("mobile")}
                    </Field>
                    <Field>
                      <FieldLabel htmlFor={fieldId(row.key, "address")}>{t("address")}</FieldLabel>
                      <Input
                        id={fieldId(row.key, "address")}
                        maxLength={ADDRESS_MAX_LENGTH}
                        value={row.address}
                        onChange={(event) => change(row.key, { address: event.target.value })}
                      />
                    </Field>
                  </div>
                </li>
              );
            })}
          </ol>
          <div className="flex flex-wrap items-center justify-between gap-3">
            {rows.length < NOMINEES_MAX ? (
              <Button type="button" variant="outline" id={`${id}-add`} onClick={add}>
                <PlusIcon data-icon="inline-start" aria-hidden="true" />
                {t("addRow")}
              </Button>
            ) : (
              <p id={`${id}-add`} tabIndex={-1} className="text-sm text-muted-foreground">
                {t("max")}
              </p>
            )}
            {rows.length > 0 ? (
              <p
                id={`${id}-total`}
                tabIndex={-1}
                role="status"
                className={totalOff ? "font-semibold text-destructive-text" : "font-semibold text-heading"}
              >
                {totalOff ? t("totalNeeds", { total }) : t("total", { total })}
              </p>
            ) : null}
          </div>
        </form>
      </SheetBody>
      <SheetFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          {t("cancel")}
        </Button>
        <Button type="submit" form={`${id}-form`} loading={save.isPending}>
          {save.isPending ? t("saving") : t("save")}
        </Button>
      </SheetFooter>
    </>
  );
}
