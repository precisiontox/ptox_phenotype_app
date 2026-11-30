#!/usr/bin/env python3
from __future__ import annotations

import argparse
import csv
import math
import re
from collections import Counter, defaultdict
from pathlib import Path


APP_ROOT = Path(__file__).resolve().parent
PROJECT_ROOT = APP_ROOT.parent
DEFAULT_OUTPUT_DIR = PROJECT_ROOT / "analysis_outputs"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Create exploratory chemical groupings from phenotype metrics."
    )
    parser.add_argument(
        "--scores",
        default=str(DEFAULT_OUTPUT_DIR / "endpoint_deviation_scores.tsv"),
        help="Input metric score TSV from export_endpoint_deviation_groups.py.",
    )
    parser.add_argument(
        "--groups",
        default=str(DEFAULT_OUTPUT_DIR / "endpoint_deviation_groups.tsv"),
        help="Input endpoint group TSV from export_endpoint_deviation_groups.py.",
    )
    parser.add_argument(
        "--output-dir",
        default=str(DEFAULT_OUTPUT_DIR),
        help="Directory for generated grouping TSV files.",
    )
    parser.add_argument(
        "--clusters",
        type=int,
        default=8,
        help="Number of phenotype signature clusters.",
    )
    parser.add_argument(
        "--category-min-endpoints",
        type=int,
        default=2,
        help="Minimum endpoint hits for category/biosystem aggregate groups.",
    )
    parser.add_argument(
        "--pattern-min-chemicals",
        type=int,
        default=3,
        help="Minimum chemicals required to emit a direction-pattern group.",
    )
    return parser.parse_args()


def slugify(value: str) -> str:
    slug = re.sub(r"[^A-Za-z0-9]+", "_", value or "").strip("_").lower()
    return slug or "unknown"


def read_scores(path: Path) -> list[dict[str, str]]:
    with path.open(newline="", encoding="utf-8") as handle:
        return list(csv.DictReader(handle, delimiter="\t"))


def parse_group_name(group_name: str) -> tuple[str | None, str | None, str | None]:
    for metric in ("z_score", "dose_response_evidence"):
        for suffix in ("up_HC", "down_HC", "up", "down"):
            marker = f"_{metric}_{suffix}"
            if group_name.endswith(marker):
                return group_name[: -len(marker)], metric, suffix
    return None, None, None


def read_groups(path: Path) -> dict[tuple[str, str, str, str, str], set[str]]:
    groups: dict[tuple[str, str, str, str, str], set[str]] = {}
    with path.open(newline="", encoding="utf-8") as handle:
        reader = csv.reader(handle, delimiter="\t")
        for row in reader:
            if len(row) < 4:
                continue
            group_name, category, biosystem, code_field = row[:4]
            endpoint, metric, suffix = parse_group_name(group_name)
            if endpoint is None or metric is None or suffix is None:
                continue
            groups[(endpoint, category, biosystem, metric, suffix)] = set(code_field.split())
    return groups


def endpoint_group_rows(groups: dict[tuple[str, str, str, str, str], set[str]]) -> list[list[object]]:
    rows: list[list[object]] = []
    for endpoint, category, biosystem, metric, suffix in sorted(groups):
        chemicals = sorted(groups[(endpoint, category, biosystem, metric, suffix)])
        group_name = f"{endpoint}_{metric}_{suffix}"
        group_type = f"{category}_{biosystem}"
        rows.append([group_name, group_type, " ".join(chemicals)])
    return rows


def write_tsv(path: Path, header: list[str], rows: list[list[object]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle, delimiter="\t")
        writer.writerow(header)
        writer.writerows(rows)


def write_group_type_legend(path: Path) -> None:
    rows = [
        [
            "pheno_category_biosystem",
            "Endpoint-level group from endpoint_deviation_groups.tsv. The tag combines the phenotype category and biosystem/organism context.",
        ],
        [
            "signature_cluster",
            "Chemicals clustered by their full z-score phenotype signature across endpoints.",
        ],
        [
            "category_biosystem_activity",
            "Chemicals active across multiple z-score endpoints within the same phenotype category and biosystem.",
        ],
        [
            "direction_pattern",
            "Chemicals sharing the same multi-endpoint up/down z-score pattern within a category and biosystem.",
        ],
        [
            "dose_response_consistency",
            "Endpoint groups where z-score and dose-response evidence agree in direction.",
        ],
    ]
    write_tsv(path, ["group_type", "description"], rows)


def dot(left: list[float], right: list[float]) -> float:
    return sum(a * b for a, b in zip(left, right))


def normalized(values: list[float]) -> list[float]:
    norm = math.sqrt(dot(values, values))
    if norm == 0:
        return values[:]
    return [value / norm for value in values]


def kmeans(vectors: dict[str, list[float]], k: int, max_iter: int = 100) -> dict[str, int]:
    chemicals = sorted(vectors)
    if not chemicals:
        return {}
    k = max(1, min(k, len(chemicals)))
    centroids = [vectors[chemicals[round(i * (len(chemicals) - 1) / max(1, k - 1))]][:] for i in range(k)]
    assignments: dict[str, int] = {}

    for _ in range(max_iter):
        changed = False
        for chemical in chemicals:
            scores = [dot(vectors[chemical], centroid) for centroid in centroids]
            cluster = max(range(k), key=lambda idx: (scores[idx], -idx))
            if assignments.get(chemical) != cluster:
                assignments[chemical] = cluster
                changed = True
        new_centroids = []
        for cluster in range(k):
            members = [vectors[chemical] for chemical in chemicals if assignments[chemical] == cluster]
            if not members:
                new_centroids.append(centroids[cluster])
                continue
            mean = [sum(values) / len(members) for values in zip(*members)]
            new_centroids.append(normalized(mean))
        centroids = new_centroids
        if not changed:
            break
    return assignments


def phenotype_signature_clusters(scores: list[dict[str, str]], cluster_count: int) -> tuple[list[list[object]], list[list[object]]]:
    values: dict[tuple[str, str], float] = {}
    features: set[str] = set()
    chemicals: set[str] = set()
    for row in scores:
        if row["metric type"] != "z-score":
            continue
        chemical = row["chemical"]
        feature = f"{row['endpoint category']}|{row['endpoint name']}"
        value = max(-5.0, min(5.0, float(row["metric value"])))
        values[(chemical, feature)] = value
        features.add(feature)
        chemicals.add(chemical)

    ordered_features = sorted(features)
    vectors = {
        chemical: normalized([values.get((chemical, feature), 0.0) for feature in ordered_features])
        for chemical in sorted(chemicals)
    }
    assignments = kmeans(vectors, cluster_count)
    cluster_members: dict[int, list[str]] = defaultdict(list)
    for chemical, cluster in assignments.items():
        cluster_members[cluster].append(chemical)

    group_rows: list[list[object]] = []
    assignment_rows: list[list[object]] = []
    for cluster in sorted(cluster_members):
        members = sorted(cluster_members[cluster])
        means = []
        for feature in ordered_features:
            mean_value = sum(values.get((chemical, feature), 0.0) for chemical in members) / len(members)
            if abs(mean_value) >= 0.5:
                means.append((feature, mean_value))
        top_pos = "; ".join(f"{feature}={value:.2f}" for feature, value in sorted(means, key=lambda item: item[1], reverse=True)[:5])
        top_neg = "; ".join(f"{feature}={value:.2f}" for feature, value in sorted(means, key=lambda item: item[1])[:5])
        group_rows.append([
            f"phenotype_signature_cluster_{cluster + 1:02d}",
            "phenotype_signature_similarity",
            len(members),
            " ".join(members),
            top_pos,
            top_neg,
        ])
        for chemical in members:
            assignment_rows.append([chemical, f"phenotype_signature_cluster_{cluster + 1:02d}"])
    return group_rows, assignment_rows


def category_biosystem_groups(
    groups: dict[tuple[str, str, str, str, str], set[str]],
    min_endpoints: int,
) -> tuple[list[list[object]], list[list[object]]]:
    counts: dict[tuple[str, str, str, str], Counter[str]] = defaultdict(Counter)
    supporting: dict[tuple[str, str, str, str, str], list[str]] = defaultdict(list)
    for (endpoint, category, biosystem, metric, suffix), chemicals in groups.items():
        if metric != "z_score" or suffix not in {"up", "down", "up_HC", "down_HC"}:
            continue
        direction = suffix
        for chemical in chemicals:
            key = (category, biosystem, metric, direction)
            counts[key][chemical] += 1
            supporting[(*key, chemical)].append(endpoint)

    group_rows: list[list[object]] = []
    detail_rows: list[list[object]] = []
    for (category, biosystem, metric, direction), counter in sorted(counts.items()):
        threshold = 1 if direction.endswith("_HC") else min_endpoints
        members = sorted(chemical for chemical, count in counter.items() if count >= threshold)
        if not members:
            continue
        name = f"{slugify(biosystem)}_{category}_{metric}_{direction}_category_group"
        group_rows.append([name, "category_biosystem_activity", category, biosystem, direction, threshold, len(members), " ".join(members)])
        for chemical in members:
            endpoints = sorted(supporting[(category, biosystem, metric, direction, chemical)])
            detail_rows.append([name, chemical, counter[chemical], "; ".join(endpoints)])
    return group_rows, detail_rows


def direction_pattern_groups(
    groups: dict[tuple[str, str, str, str, str], set[str]],
    min_chemicals: int,
) -> tuple[list[list[object]], list[list[object]]]:
    calls: dict[tuple[str, str, str], list[str]] = defaultdict(list)
    for (endpoint, category, biosystem, metric, suffix), chemicals in groups.items():
        if metric != "z_score" or suffix not in {"up", "down"}:
            continue
        for chemical in chemicals:
            calls[(category, biosystem, chemical)].append(f"{endpoint}:{suffix}")

    pattern_members: dict[tuple[str, str, tuple[str, ...]], list[str]] = defaultdict(list)
    for (category, biosystem, chemical), endpoint_calls in calls.items():
        if len(endpoint_calls) < 2:
            continue
        pattern = tuple(sorted(endpoint_calls))
        pattern_members[(category, biosystem, pattern)].append(chemical)

    group_rows: list[list[object]] = []
    detail_rows: list[list[object]] = []
    for (category, biosystem, pattern), members in sorted(pattern_members.items(), key=lambda item: (-len(item[1]), item[0])):
        members = sorted(members)
        if len(members) < min_chemicals:
            continue
        pattern_label = "__".join(slugify(call.replace(":", "_")) for call in pattern[:4])
        if len(pattern) > 4:
            pattern_label += f"__plus_{len(pattern) - 4}"
        name = f"{slugify(biosystem)}_{category}_pattern_{pattern_label}"
        pattern_text = "; ".join(pattern)
        group_rows.append([name, "direction_pattern", category, biosystem, len(pattern), len(members), pattern_text, " ".join(members)])
        for chemical in members:
            detail_rows.append([name, chemical, pattern_text])
    return group_rows, detail_rows


def dose_response_consistency_groups(
    groups: dict[tuple[str, str, str, str, str], set[str]],
) -> tuple[list[list[object]], list[list[object]]]:
    group_rows: list[list[object]] = []
    detail_rows: list[list[object]] = []
    for endpoint, category, biosystem in sorted({key[:3] for key in groups}):
        for direction in ("up", "down"):
            z = groups.get((endpoint, category, biosystem, "z_score", direction), set())
            dr = groups.get((endpoint, category, biosystem, "dose_response_evidence", direction), set())
            concordant = sorted(z & dr)
            if concordant:
                name = f"{endpoint}_z_and_dose_response_{direction}"
                group_rows.append([name, "dose_response_consistency", category, biosystem, direction, "standard", len(concordant), " ".join(concordant)])
                for chemical in concordant:
                    detail_rows.append([name, chemical, endpoint, category, biosystem, direction, "standard"])

            z_hc = groups.get((endpoint, category, biosystem, "z_score", f"{direction}_HC"), set())
            dr_hc = groups.get((endpoint, category, biosystem, "dose_response_evidence", f"{direction}_HC"), set())
            concordant_hc = sorted(z_hc & dr_hc)
            if concordant_hc:
                name = f"{endpoint}_z_and_dose_response_{direction}_HC"
                group_rows.append([name, "dose_response_consistency", category, biosystem, direction, "high_confidence", len(concordant_hc), " ".join(concordant_hc)])
                for chemical in concordant_hc:
                    detail_rows.append([name, chemical, endpoint, category, biosystem, direction, "high_confidence"])
    return group_rows, detail_rows


def main() -> int:
    args = parse_args()
    scores = read_scores(Path(args.scores))
    groups = read_groups(Path(args.groups))
    output_dir = Path(args.output_dir)

    cluster_groups, cluster_assignments = phenotype_signature_clusters(scores, args.clusters)
    write_tsv(
        output_dir / "phenotype_signature_clusters.tsv",
        ["group", "method", "n_chemicals", "chemicals", "top_positive_features", "top_negative_features"],
        cluster_groups,
    )
    write_tsv(
        output_dir / "phenotype_signature_cluster_assignments.tsv",
        ["chemical", "cluster"],
        cluster_assignments,
    )

    category_groups, category_details = category_biosystem_groups(groups, args.category_min_endpoints)
    write_tsv(
        output_dir / "phenotype_category_biosystem_groups.tsv",
        ["group", "method", "pheno_category", "biosystem", "direction", "min_endpoints", "n_chemicals", "chemicals"],
        category_groups,
    )
    write_tsv(
        output_dir / "phenotype_category_biosystem_group_details.tsv",
        ["group", "chemical", "n_supporting_endpoints", "supporting_endpoints"],
        category_details,
    )

    pattern_groups, pattern_details = direction_pattern_groups(groups, args.pattern_min_chemicals)
    write_tsv(
        output_dir / "phenotype_direction_pattern_groups.tsv",
        ["group", "method", "pheno_category", "biosystem", "n_endpoint_calls", "n_chemicals", "pattern", "chemicals"],
        pattern_groups,
    )
    write_tsv(
        output_dir / "phenotype_direction_pattern_group_details.tsv",
        ["group", "chemical", "pattern"],
        pattern_details,
    )

    consistency_groups, consistency_details = dose_response_consistency_groups(groups)
    write_tsv(
        output_dir / "phenotype_dose_response_consistency_groups.tsv",
        ["group", "method", "pheno_category", "biosystem", "direction", "confidence", "n_chemicals", "chemicals"],
        consistency_groups,
    )
    write_tsv(
        output_dir / "phenotype_dose_response_consistency_details.tsv",
        ["group", "chemical", "endpoint", "pheno_category", "biosystem", "direction", "confidence"],
        consistency_details,
    )

    combined_rows = []
    combined_rows.extend(endpoint_group_rows(groups))
    combined_rows.extend([row[0], "signature_cluster", row[3]] for row in cluster_groups)
    combined_rows.extend([row[0], "category_biosystem_activity", row[7]] for row in category_groups)
    combined_rows.extend([row[0], "direction_pattern", row[7]] for row in pattern_groups)
    combined_rows.extend([row[0], "dose_response_consistency", row[7]] for row in consistency_groups)
    combined_path = output_dir / "phenotype_chemical_groups_combined.tsv"
    combined_path.parent.mkdir(parents=True, exist_ok=True)
    with combined_path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle, delimiter="\t")
        writer.writerows(combined_rows)
    write_group_type_legend(output_dir / "phenotype_chemical_group_types.tsv")

    print(f"Wrote {len(cluster_groups)} phenotype signature clusters")
    print(f"Wrote {len(category_groups)} category/biosystem groups")
    print(f"Wrote {len(pattern_groups)} direction-pattern groups")
    print(f"Wrote {len(consistency_groups)} dose-response consistency groups")
    print(f"Wrote {len(combined_rows)} combined chemical groups")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
