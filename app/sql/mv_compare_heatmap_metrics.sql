-- Materialized compare heatmap metrics.
-- Copy of mv_compare_heatmap_metrics in ptox_central_database/ptox_database/ptoxdb/views.py,
-- which is the source of truth: change it there and copy it here.
--
-- Rebuild with:
--   DROP MATERIALIZED VIEW IF EXISTS mv_compare_heatmap_metrics;
--   \i app/sql/mv_compare_heatmap_metrics.sql
--
-- Refresh with:
--   REFRESH MATERIALIZED VIEW mv_compare_heatmap_metrics;
--
-- One row per chemical x endpoint x exposure duration x metric, for the compare heatmap.
--
-- 1. Each treated value is compared with the reference controls of its normalisation group
--    (phenotype_condition.is_reference_control / normalisation_group, set by each dataset's parser;
--    the group defaults to the condition's experiment). Values with an analysis_flag are left out,
--    and so are endpoints with one (phenotype_effect.analysis_flag, e.g. partner p-values).
-- 2. Continuous endpoints: baseline = median of the group's reference controls; z = (value - baseline)
--    / scale, where scale is the controls' spread around their own group baseline pooled over the
--    endpoint, calibrated so that 5% of control values exceed |z| = 1.96 (phenotype endpoints are
--    heavy-tailed, a MAD or SD scale flags far more controls). When the controls carry no spread at all,
--    the scale comes from all exposures instead (same calibration).
--    Count endpoints, i.e. 0/1 per organism (e.g. immobile, arrhythmia), data_type 'proportion'
--    (% of the condition's number_organisms, else the experiment's number_organisms_cells, e.g. UoB
--    immobilisation) or data_type 'count' (number of those organisms, e.g. WF Xenopus): organisms affected vs the
--    group's control rate, binomial z = (observed - expected) / sqrt(phi p0 (1 - p0) V), with p0 the
--    endpoint's pooled control rate, phi its overdispersion in the controls (>= 1) and
--    V = N_treated + N_treated^2 / N_control per group, which includes the uncertainty of the control rate. Note: with a near-zero control rate, z measures certainty
--    and saturates; 'difference' (percentage points) is the comparable effect size.
-- 3. Per concentration: median over replicate values (pooled counts for count endpoints).
-- 4. Only concentrations where fewer than half of the values were flagged (e.g. immobile animals)
--    are summarised, so near-lethal concentrations do not drive behaviour scores.
-- 5. Metrics per chemical x endpoint x duration:
--      'z-score'                 peak response, held at two neighbouring concentrations: over each
--                                adjacent pair, the weaker z when both share a sign; the largest |.|
--      'difference'              value - baseline, summarised the same way (raw value when the
--                                group has no reference controls)
--      'AUC'                     area under the z vs log10(concentration) curve divided by the
--                                log10 range = average z over the tested range (z if one concentration)
--      'z-score vs exposures'    like 'z-score', but each concentration's score is set against all
--                                exposures of the endpoint instead of the controls (see exposure_reference)
-- 6. Endpoints with phenotype_effect.expected_direction count deviations only in that direction (others = 0).
CREATE MATERIALIZED VIEW IF NOT EXISTS mv_compare_heatmap_metrics AS
WITH base AS (
    SELECT
        c.ptx_code,
        pr.phenotype_effect_id,
        pe.phenotype_experiment_id,
        pc.is_control,
        pc.is_reference_control,
        COALESCE(pc.normalisation_group, 'experiment:' || pe.phenotype_experiment_id::TEXT) AS norm_group,
        pc.exposure_concentration,
        -- Missing duration as -1 inside the view (NULL again in the output): every join below is then a
        -- plain equality, which Postgres can hash and estimate. IS NOT DISTINCT FROM joins made it plan
        -- nested loops over ~40k x 40k rows (a build of many minutes instead of seconds)
        COALESCE(
            CASE
                WHEN pe.biosystem_id = 1 AND pe.partner_id = 'UFZ' AND pc.exposure_duration IN (19, 22, 24)
                    THEN 24::DOUBLE PRECISION
                WHEN pe.biosystem_id = 1 AND pe.partner_id = 'UFZ' AND pc.exposure_duration IN (91, 94, 96)
                    THEN 96::DOUBLE PRECISION
                WHEN pe.biosystem_id = 1 AND pe.partner_id = 'UFZ'
                    THEN NULL
                ELSE pc.exposure_duration::DOUBLE PRECISION
            END,
            -1
        ) AS exposure_duration,
        pr.analysis_flag,
        pef.data_type,
        -- Organisms per value: the condition's own count (e.g. larvae per EMBL Drosophila well),
        -- else the experiment's number_organisms_cells when it is a single number, else 1
        COALESCE(
            pc.number_organisms,
            CASE
                WHEN pe.number_organisms_cells ~ '^[0-9]+([.][0-9]+)?$'
                    THEN CAST(pe.number_organisms_cells AS DOUBLE PRECISION)
            END,
            1
        ) AS n_organisms,
        CAST(pr.effect_value AS DOUBLE PRECISION) AS value_num
    FROM phenotype_record pr
    JOIN phenotype_condition pc
      ON pr.phenotype_condition_id = pc.phenotype_condition_id
    JOIN phenotype_experiment pe
      ON pc.phenotype_experiment_id = pe.phenotype_experiment_id
    JOIN phenotype_effect pef
      ON pr.phenotype_effect_id = pef.phenotype_effect_id
    LEFT JOIN chemical c
      ON pc.ptx_code = c.ptx_code
    WHERE
        pef.analysis_flag IS NULL
        AND (
            pc.sample_type IS NULL
            OR pc.sample_type <> 'no_cells'
        )
        AND pr.effect_value IS NOT NULL
        AND pr.effect_value ~ '^[+-]?([0-9]*[.])?[0-9]+$'
        AND NOT (
            pe.biosystem_id = 1
            AND pe.partner_id = 'UFZ'
            AND (
                pc.exposure_duration IS NULL
                OR pc.exposure_duration NOT IN (19, 22, 24, 91, 94, 96)
            )
        )
),
binary_effects AS (
    -- 0/1 endpoints recorded per individual (e.g. EMBL Daphnia immobile, zebrafish arrhythmia)
    SELECT phenotype_effect_id
    FROM base
    GROUP BY phenotype_effect_id
    HAVING BOOL_AND(value_num IN (0, 1))
),
usable AS (
    -- Count endpoints are scored as successes out of trials (organisms): 0/1 endpoints (one organism
    -- per value), data_type 'proportion' (% of the vessel's organisms, e.g. UoB immobilisation) and
    -- data_type 'count' (number of the vessel's organisms affected, e.g. WF Xenopus symptoms)
    SELECT
        b.*,
        (b.data_type IN ('proportion', 'count') OR be.phenotype_effect_id IS NOT NULL) AS is_count,
        CASE
            WHEN b.data_type IN ('proportion', 'count') THEN b.n_organisms
            WHEN be.phenotype_effect_id IS NOT NULL THEN 1
        END AS trials,
        CASE
            WHEN b.data_type = 'proportion' THEN LEAST(GREATEST(b.value_num, 0), 100) / 100 * b.n_organisms
            WHEN b.data_type = 'count' THEN LEAST(GREATEST(b.value_num, 0), b.n_organisms)
            WHEN be.phenotype_effect_id IS NOT NULL THEN b.value_num
        END AS successes
    FROM base b
    LEFT JOIN binary_effects be
      ON b.phenotype_effect_id = be.phenotype_effect_id
    WHERE b.analysis_flag IS NULL
),
group_baseline AS (
    SELECT
        norm_group,
        phenotype_effect_id,
        exposure_duration,
        CASE
            WHEN BOOL_OR(is_count) THEN AVG(value_num)
            ELSE PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY value_num)
        END AS baseline,
        SUM(successes) / NULLIF(SUM(trials), 0) AS baseline_proportion,
        SUM(trials) AS reference_trials,
        COUNT(*) AS n_reference
    FROM usable
    WHERE is_reference_control
    GROUP BY norm_group, phenotype_effect_id, exposure_duration
),
effect_scale AS (
    -- Continuous endpoints only. Groups with a single reference value carry no information on spread
    SELECT
        u.phenotype_effect_id,
        u.exposure_duration,
        PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY ABS(u.value_num - g.baseline)) / 1.96 AS calibrated_scale,
        STDDEV_SAMP(u.value_num - g.baseline) AS sd_scale
    FROM usable u
    JOIN group_baseline g
      ON u.norm_group = g.norm_group
     AND u.phenotype_effect_id = g.phenotype_effect_id
     AND u.exposure_duration = g.exposure_duration
    WHERE u.is_reference_control
      AND NOT u.is_count
      AND g.n_reference >= 2
    GROUP BY u.phenotype_effect_id, u.exposure_duration
),
exposure_scale AS (
    -- Fallback for continuous endpoints whose controls carry no spread (e.g. IUB C. elegans size: every
    -- control at 900 um): the spread of all exposures around their group baseline, calibrated the same way
    -- (95th percentile / 1.96), i.e. how unusual a value is compared with what the chemicals generally do.
    -- Numeric endpoints only: e.g. UFZ zebrafish 'boolean' phenotype endpoints hold values 102-201 (unclear)
    SELECT
        u.phenotype_effect_id,
        u.exposure_duration,
        PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY ABS(u.value_num - g.baseline)) / 1.96 AS exposure_scale
    FROM usable u
    JOIN group_baseline g
      ON u.norm_group = g.norm_group
     AND u.phenotype_effect_id = g.phenotype_effect_id
     AND u.exposure_duration = g.exposure_duration
    WHERE NOT u.is_control
      AND NOT u.is_count
      AND u.data_type = 'numeric'
      AND u.ptx_code IS NOT NULL
    GROUP BY u.phenotype_effect_id, u.exposure_duration
),
control_rate AS (
    -- Count endpoints: pooled control rate p0, smoothed (+0.5 / +1) so a rate of 0 still gives a finite z,
    -- and overdispersion phi: Pearson statistic of the controls around their group's rate per degree of
    -- freedom, at least 1 (wells can vary more than binomial chance, e.g. larvae lost in handling)
    SELECT
        u.phenotype_effect_id,
        u.exposure_duration,
        (SUM(u.successes) + 0.5) / (SUM(u.trials) + 1) AS p0,
        GREATEST(1.0, COALESCE(
            SUM(
                (u.successes - u.trials * g.baseline_proportion) ^ 2
                / NULLIF(u.trials * g.baseline_proportion * (1 - g.baseline_proportion), 0)
            )
            / NULLIF(
                COUNT(*) FILTER (WHERE g.baseline_proportion > 0 AND g.baseline_proportion < 1)
                - COUNT(DISTINCT u.norm_group) FILTER (WHERE g.baseline_proportion > 0 AND g.baseline_proportion < 1),
                0
            ),
            1.0
        )) AS phi
    FROM usable u
    JOIN group_baseline g
      ON u.norm_group = g.norm_group
     AND u.phenotype_effect_id = g.phenotype_effect_id
     AND u.exposure_duration = g.exposure_duration
    WHERE u.is_reference_control
      AND u.is_count
    GROUP BY u.phenotype_effect_id, u.exposure_duration
),
treated AS (
    SELECT
        u.ptx_code,
        u.phenotype_effect_id,
        u.exposure_duration,
        u.exposure_concentration,
        u.phenotype_experiment_id,
        u.norm_group,
        u.is_count,
        u.successes,
        u.trials,
        g.baseline_proportion,
        g.reference_trials,
        u.value_num - COALESCE(g.baseline, 0) AS diff,
        g.baseline IS NOT NULL AS has_control,
        CASE
            WHEN g.baseline IS NULL OR u.is_count THEN NULL
            ELSE (u.value_num - g.baseline) / COALESCE(
                NULLIF(s.calibrated_scale, 0),
                NULLIF(s.sd_scale, 0),
                NULLIF(x.exposure_scale, 0)
            )
        END AS z
    FROM usable u
    LEFT JOIN group_baseline g
      ON u.norm_group = g.norm_group
     AND u.phenotype_effect_id = g.phenotype_effect_id
     AND u.exposure_duration = g.exposure_duration
    LEFT JOIN effect_scale s
      ON u.phenotype_effect_id = s.phenotype_effect_id
     AND u.exposure_duration = s.exposure_duration
    LEFT JOIN exposure_scale x
      ON u.phenotype_effect_id = x.phenotype_effect_id
     AND u.exposure_duration = x.exposure_duration
    WHERE NOT u.is_control
      AND u.ptx_code IS NOT NULL
),
count_terms AS (
    -- Count endpoints, per concentration: observed - expected successes, and the variance factor of that
    -- difference, which includes the uncertainty of each group's control rate (two-sample):
    -- sum over groups of N_treated + N_treated^2 / N_control (organisms)
    SELECT
        ptx_code,
        phenotype_effect_id,
        exposure_duration,
        exposure_concentration,
        SUM(observed_minus_expected) AS observed_minus_expected,
        SUM(variance_factor) AS variance_factor
    FROM (
        SELECT
            ptx_code,
            phenotype_effect_id,
            exposure_duration,
            exposure_concentration,
            SUM(successes - baseline_proportion * trials) AS observed_minus_expected,
            SUM(trials) + SUM(trials) ^ 2 / NULLIF(MAX(reference_trials), 0) AS variance_factor
        FROM treated
        WHERE is_count
          AND has_control
        GROUP BY ptx_code, phenotype_effect_id, exposure_duration, exposure_concentration, norm_group
    ) per_group
    GROUP BY ptx_code, phenotype_effect_id, exposure_duration, exposure_concentration
),
flagged_share AS (
    SELECT
        ptx_code,
        phenotype_effect_id,
        exposure_duration,
        exposure_concentration,
        AVG(CASE WHEN analysis_flag IS NOT NULL THEN 1.0 ELSE 0.0 END) AS share
    FROM base
    WHERE NOT is_control
      AND ptx_code IS NOT NULL
    GROUP BY ptx_code, phenotype_effect_id, exposure_duration, exposure_concentration
),
concentration_scores AS (
    SELECT
        t.ptx_code,
        t.phenotype_effect_id,
        t.exposure_duration,
        t.exposure_concentration,
        CASE
            WHEN BOOL_OR(t.is_count) THEN AVG(t.diff)
            ELSE PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY t.diff)
        END AS diff,
        CASE
            -- Count endpoints: (observed - expected successes) / its binomial SD at the control rate
            WHEN BOOL_OR(t.is_count) AND BOOL_AND(t.has_control)
                THEN MAX(ct.observed_minus_expected) / NULLIF(SQRT(
                    MAX(cr.phi) * MAX(cr.p0) * (1 - MAX(cr.p0)) * MAX(ct.variance_factor)
                ), 0)
            WHEN BOOL_OR(t.is_count) THEN NULL
            ELSE PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY t.z)
        END AS z
    FROM treated t
    LEFT JOIN control_rate cr
      ON t.phenotype_effect_id = cr.phenotype_effect_id
     AND t.exposure_duration = cr.exposure_duration
    LEFT JOIN count_terms ct
      ON t.ptx_code = ct.ptx_code
     AND t.phenotype_effect_id = ct.phenotype_effect_id
     AND t.exposure_duration = ct.exposure_duration
     AND t.exposure_concentration = ct.exposure_concentration
    GROUP BY t.ptx_code, t.phenotype_effect_id, t.exposure_duration, t.exposure_concentration
),
valid_concentrations AS (
    SELECT cs.*
    FROM concentration_scores cs
    LEFT JOIN flagged_share f
      ON cs.ptx_code = f.ptx_code
     AND cs.phenotype_effect_id = f.phenotype_effect_id
     AND cs.exposure_duration = f.exposure_duration
     AND cs.exposure_concentration = f.exposure_concentration
    WHERE COALESCE(f.share, 0) < 0.5
),
exposure_reference AS (
    -- 'z-score vs exposures': each chemical x concentration score (diff: median difference from the
    -- baseline, or the raw value without controls) against all exposures of the endpoint: centre = their
    -- median, scale = 95th percentile of |diff - centre| / 1.96. Shows which chemicals respond differently
    -- from the rest, also for endpoints without usable controls.
    SELECT
        phenotype_effect_id,
        exposure_duration,
        PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY diff) AS centre
    FROM valid_concentrations
    WHERE diff IS NOT NULL
    GROUP BY phenotype_effect_id, exposure_duration
),
exposure_reference_scale AS (
    SELECT
        v.phenotype_effect_id,
        v.exposure_duration,
        PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY ABS(v.diff - r.centre)) / 1.96 AS scale
    FROM valid_concentrations v
    JOIN exposure_reference r
      ON v.phenotype_effect_id = r.phenotype_effect_id
     AND v.exposure_duration = r.exposure_duration
    WHERE v.diff IS NOT NULL
    GROUP BY v.phenotype_effect_id, v.exposure_duration
),
scored_concentrations AS (
    -- phenotype_effect.expected_direction: deviations against the meaningful direction count as no effect
    -- (CASE, not GREATEST/LEAST, which ignore NULL and would turn a missing score into 0)
    -- (0), e.g. a decrease in agonist reporter activation; applied after the comparison with all exposures
    SELECT
        v.ptx_code,
        v.phenotype_effect_id,
        v.exposure_duration,
        v.exposure_concentration,
        CASE pef.expected_direction
            WHEN 'increase' THEN CASE WHEN v.diff < 0 THEN 0 ELSE v.diff END
            WHEN 'decrease' THEN CASE WHEN v.diff > 0 THEN 0 ELSE v.diff END
            ELSE v.diff
        END AS diff,
        CASE pef.expected_direction
            WHEN 'increase' THEN CASE WHEN v.z < 0 THEN 0 ELSE v.z END
            WHEN 'decrease' THEN CASE WHEN v.z > 0 THEN 0 ELSE v.z END
            ELSE v.z
        END AS z,
        CASE pef.expected_direction
            WHEN 'increase' THEN CASE WHEN (v.diff - r.centre) / NULLIF(rs.scale, 0) < 0 THEN 0 ELSE (v.diff - r.centre) / NULLIF(rs.scale, 0) END
            WHEN 'decrease' THEN CASE WHEN (v.diff - r.centre) / NULLIF(rs.scale, 0) > 0 THEN 0 ELSE (v.diff - r.centre) / NULLIF(rs.scale, 0) END
            ELSE (v.diff - r.centre) / NULLIF(rs.scale, 0)
        END AS z_exposures
    FROM valid_concentrations v
    JOIN phenotype_effect pef
      ON v.phenotype_effect_id = pef.phenotype_effect_id
    LEFT JOIN exposure_reference r
      ON v.phenotype_effect_id = r.phenotype_effect_id
     AND v.exposure_duration = r.exposure_duration
    LEFT JOIN exposure_reference_scale rs
      ON v.phenotype_effect_id = rs.phenotype_effect_id
     AND v.exposure_duration = rs.exposure_duration
),
chemical_counts AS (
    SELECT
        t.ptx_code,
        t.phenotype_effect_id,
        t.exposure_duration,
        COUNT(DISTINCT t.phenotype_experiment_id) AS n_experiments,
        COUNT(DISTINCT t.phenotype_experiment_id) FILTER (WHERE t.has_control) AS n_with_control,
        COUNT(DISTINCT t.phenotype_experiment_id) FILTER (WHERE NOT t.has_control) AS n_without_control
    FROM treated t
    JOIN valid_concentrations v
      ON t.ptx_code = v.ptx_code
     AND t.phenotype_effect_id = v.phenotype_effect_id
     AND t.exposure_duration = v.exposure_duration
     AND t.exposure_concentration = v.exposure_concentration
    GROUP BY t.ptx_code, t.phenotype_effect_id, t.exposure_duration
),
concentration_pairs AS (
    -- A peak must hold at two neighbouring concentrations: each adjacent pair scores the weaker of
    -- its two values when both have the same sign (0 otherwise), so a single noisy concentration
    -- cannot make a hit. A chemical tested at one concentration uses that value.
    SELECT
        ptx_code,
        phenotype_effect_id,
        exposure_duration,
        exposure_concentration,
        COUNT(*) OVER (PARTITION BY ptx_code, phenotype_effect_id, exposure_duration) AS n_concentrations,
        z,
        diff,
        z_exposures,
        LAG(z) OVER w AS prev_z,
        LAG(diff) OVER w AS prev_diff,
        LAG(z_exposures) OVER w AS prev_z_exposures
    FROM scored_concentrations
    WINDOW w AS (
        PARTITION BY ptx_code, phenotype_effect_id, exposure_duration
        ORDER BY exposure_concentration
    )
),
pair_scores AS (
    SELECT
        ptx_code,
        phenotype_effect_id,
        exposure_duration,
        exposure_concentration,
        CASE
            WHEN n_concentrations = 1 THEN z
            WHEN SIGN(z) = SIGN(prev_z) THEN SIGN(z) * LEAST(ABS(z), ABS(prev_z))
            WHEN z IS NOT NULL AND prev_z IS NOT NULL THEN 0
        END AS z,
        CASE
            WHEN n_concentrations = 1 THEN diff
            WHEN SIGN(diff) = SIGN(prev_diff) THEN SIGN(diff) * LEAST(ABS(diff), ABS(prev_diff))
            WHEN diff IS NOT NULL AND prev_diff IS NOT NULL THEN 0
        END AS diff,
        CASE
            WHEN n_concentrations = 1 THEN z_exposures
            WHEN SIGN(z_exposures) = SIGN(prev_z_exposures)
                THEN SIGN(z_exposures) * LEAST(ABS(z_exposures), ABS(prev_z_exposures))
            WHEN z_exposures IS NOT NULL AND prev_z_exposures IS NOT NULL THEN 0
        END AS z_exposures
    FROM concentration_pairs
),
peak AS (
    SELECT DISTINCT ON (ptx_code, phenotype_effect_id, exposure_duration)
        ptx_code,
        phenotype_effect_id,
        exposure_duration,
        diff,
        z
    FROM pair_scores
    WHERE z IS NOT NULL OR diff IS NOT NULL
    ORDER BY
        ptx_code,
        phenotype_effect_id,
        exposure_duration,
        ABS(z) DESC NULLS LAST,
        ABS(diff) DESC NULLS LAST,
        exposure_concentration
),
peak_exposures AS (
    SELECT DISTINCT ON (ptx_code, phenotype_effect_id, exposure_duration)
        ptx_code,
        phenotype_effect_id,
        exposure_duration,
        z_exposures
    FROM pair_scores
    WHERE z_exposures IS NOT NULL
    ORDER BY
        ptx_code,
        phenotype_effect_id,
        exposure_duration,
        ABS(z_exposures) DESC,
        exposure_concentration
),
directed_concentrations AS (
    -- z with expected_direction applied, as in scored_concentrations. Kept separate: reading
    -- scored_concentrations twice made Postgres plan the whole view far slower (minutes instead of seconds)
    SELECT
        v.ptx_code,
        v.phenotype_effect_id,
        v.exposure_duration,
        v.exposure_concentration,
        CASE pef.expected_direction
            WHEN 'increase' THEN CASE WHEN v.z < 0 THEN 0 ELSE v.z END
            WHEN 'decrease' THEN CASE WHEN v.z > 0 THEN 0 ELSE v.z END
            ELSE v.z
        END AS z
    FROM valid_concentrations v
    JOIN phenotype_effect pef
      ON v.phenotype_effect_id = pef.phenotype_effect_id
    WHERE v.exposure_concentration > 0
      AND v.z IS NOT NULL
),
auc_steps AS (
    SELECT
        ptx_code,
        phenotype_effect_id,
        exposure_duration,
        z,
        LOG(exposure_concentration) AS log_conc,
        LAG(z) OVER w AS prev_z,
        LAG(LOG(exposure_concentration)) OVER w AS prev_log_conc
    FROM directed_concentrations
    WINDOW w AS (
        PARTITION BY ptx_code, phenotype_effect_id, exposure_duration
        ORDER BY exposure_concentration
    )
),
auc AS (
    SELECT
        ptx_code,
        phenotype_effect_id,
        exposure_duration,
        CASE
            WHEN MAX(log_conc) > MIN(log_conc)
                THEN SUM(0.5 * (z + prev_z) * (log_conc - prev_log_conc)) / (MAX(log_conc) - MIN(log_conc))
            ELSE AVG(z)
        END AS metric_value
    FROM auc_steps
    GROUP BY ptx_code, phenotype_effect_id, exposure_duration
),
metrics AS (
    SELECT ptx_code, phenotype_effect_id, exposure_duration, 'difference'::TEXT AS metric_type, diff AS metric_value
    FROM peak
    UNION ALL
    SELECT ptx_code, phenotype_effect_id, exposure_duration, 'z-score'::TEXT, z
    FROM peak
    UNION ALL
    SELECT ptx_code, phenotype_effect_id, exposure_duration, 'AUC'::TEXT, metric_value
    FROM auc
    UNION ALL
    SELECT ptx_code, phenotype_effect_id, exposure_duration, 'z-score vs exposures'::TEXT, z_exposures
    FROM peak_exposures
)
SELECT
    m.ptx_code,
    m.phenotype_effect_id,
    NULLIF(m.exposure_duration, -1) AS exposure_duration,
    m.metric_type,
    m.metric_value,
    cc.n_experiments,
    cc.n_with_control,
    cc.n_without_control
FROM metrics m
JOIN chemical_counts cc
  ON m.ptx_code = cc.ptx_code
 AND m.phenotype_effect_id = cc.phenotype_effect_id
 AND m.exposure_duration = cc.exposure_duration
WHERE m.metric_value IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_mv_compare_heatmap_metrics_lookup
    ON mv_compare_heatmap_metrics (metric_type, phenotype_effect_id, exposure_duration, ptx_code);

CREATE INDEX IF NOT EXISTS idx_mv_compare_heatmap_metrics_ptx
    ON mv_compare_heatmap_metrics (ptx_code);
