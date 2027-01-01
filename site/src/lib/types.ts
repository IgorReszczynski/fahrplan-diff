export type DayType = "weekday" | "saturday" | "sunday";
export type Side = "old" | "new";
export type Confirmation = "final" | "confirmed" | "not_confirmed";

export interface Feed {
  timetable_year: number;
  kind: "final" | "draft";
  format: "gtfs" | "hrdf" | "netex";
  published_on: string;
  file_hash: string;
}

export interface Timetables {
  comparison_id: string;
  purpose: "consultation" | "annual_change" | "backtest";
  old: Feed;
  new: Feed;
}

export type StateValue =
  | { state: "value"; value: number; dates_total: number; dates_holding?: number }
  | { state: "no_service"; dates_total: number; dates_holding?: number }
  | { state: "unknown" };

export type Change = { kind: "difference"; value: number } | { kind: "service_started" | "service_ended" | "no_service_in_both" };

export interface Place {
  kind: "municipality" | "foreign";
  id: string;
  name: string;
}

export type MetricName =
  | "stop_departures"
  | "first_departure"
  | "last_departure"
  | "direct_journeys"
  | "first_direct"
  | "last_direct"
  | "mean_wait"
  | "operating_start"
  | "operating_end"
  | "interval";

export type Reason =
  | "source_missing"
  | "outside_draft_coverage"
  | "trips_may_be_missing"
  | "replacement_not_in_draft"
  | "unconfirmed"
  | "low_match_confidence"
  | "interval_only_in_one_feed"
  | "link_only_in_one_feed"
  | "differs_between_dates";

export interface Metric {
  metric: MetricName;
  place?: Place;
  direction?: "to_place" | "from_place";
  band?: { start_s: number; end_s: number };
  line_id?: string;
  day_type: DayType;
  old: StateValue;
  new: StateValue;
  comparable: boolean;
  confirmation: Confirmation;
  reason?: Reason;
  change?: Change;
  incomplete_lines: string[];
  evidence: string;
}

export type CoverageStatus =
  | "complete"
  | "unconfirmed"
  | "replacement_not_in_draft"
  | "trips_may_be_missing"
  | "absent_voluntary"
  | "absent_unexplained"
  | "line_match_uncertain";

export interface Line {
  line_id: string;
  name: string;
  operator: string;
  coverage: { status: CoverageStatus; confirmation?: { by: string; on: string }; evidence: string } | null;
}

export interface Trips {
  dates_served: number;
  dates_total: number;
  trips: number;
  linked_trips: number;
}

export interface Destination {
  place: Place;
  day_type: DayType;
  old: Trips | null;
  new: Trips | null;
  status: "gained" | "lost" | "kept" | "not_comparable";
  confirmation: Confirmation;
  reason?: Reason;
  evidence: string;
}

export type EventType =
  | "trip_removed"
  | "trip_replaced"
  | "trip_added"
  | "trip_shifted"
  | "trip_faster"
  | "trip_slower"
  | "trip_dates_moved"
  | "trip_extended"
  | "trip_shortened"
  | "call_removed"
  | "call_added"
  | "call_use_changed"
  | "nearest_trip_differs"
  | "through_running_added"
  | "through_running_removed"
  | "line_removed"
  | "line_added"
  | "line_renumbered"
  | "stop_closed"
  | "stop_opened"
  | "stop_moved"
  | "stop_renamed"
  | "not_in_draft";

export interface ChangeEvent {
  event_id: string;
  type: EventType;
  day_type: DayType;
  dates_affected: number;
  dates_compared: number;
  line_id?: string;
  stop_name?: string;
  old_time_s?: number;
  new_time_s?: number;
  evidence: string;
}

export interface Source {
  id: string;
  attribution: string;
  url: string;
  terms_url: string;
}

export interface MunicipalityFile {
  notice: string;
  data_version: string;
  published_on: string;
  timetables: Timetables;
  municipality: { bfs_nr: number; name: string; canton: Canton; status_date: string };
  headline: "changed" | "unchanged" | "unchanged_where_comparable" | "not_comparable" | "no_stop";
  lines: Line[];
  metrics: Metric[];
  direct_destinations: Destination[];
  changes: ChangeEvent[];
  unexplained: { count: number; evidence: string } | null;
  evidence_file: string;
  sources: Source[];
}

export interface Former {
  name: string;
  bfs_nr: number;
  until: string;
  relation: "renamed" | "renumbered" | "merged_into" | "split_into";
}

export interface IndexFile {
  notice: string;
  data_version: string;
  status_date: string;
  municipalities: { bfs_nr: number; name: string; canton: Canton; former: Former[] }[];
  sources: Source[];
}

export type EvidenceRow = [number, string, string | null, string | null, number | null, number | null];

export interface EvidenceFile {
  data_version: string;
  timetables: Timetables;
  bfs_nr: number;
  files: { file_hash: string; name: string; url: string }[];
  rows: EvidenceRow[];
  evidence: Record<string, { old: number[]; new: number[] }>;
}

export interface DepartureList {
  dates_total: number;
  departures: [number, number][];
}

export interface Total {
  value: number;
  dates_total: number;
}

export interface NamedDepartures {
  operator: string;
  name: string;
  day_type: DayType;
  mode: string;
  old: Total;
  new: Total;
}

export interface StopDepartures {
  stop_number: number | null;
  name: string;
  name_old?: string;
  day_type: DayType;
  old: Total;
  new: Total;
}

export interface DeparturesFile {
  comparison_id: string;
  bfs_nr: number;
  file_hash: { old: string; new: string };
  day_types: Record<DayType, Record<Side, DepartureList | null>>;
  by_name: NamedDepartures[];
  by_stop: StopDepartures[];
  first_from_night: Record<DayType, Record<Side, boolean>>;
}

export type Canton =
  | "AG" | "AI" | "AR" | "BE" | "BL" | "BS" | "FR" | "GE" | "GL" | "GR" | "JU" | "LU" | "NE"
  | "NW" | "OW" | "SG" | "SH" | "SO" | "SZ" | "TG" | "TI" | "UR" | "VD" | "VS" | "ZG" | "ZH";
