"use client";

import { useEffect, useMemo, useRef } from "react";
// Modular ECharts: only the chart types and parts the app uses are bundled,
// instead of the whole library (~1 MB). Add to the list below when a chart
// needs a new series type or component.
import * as echarts from "echarts/core";
import { BarChart, LineChart, PieChart } from "echarts/charts";
import {
    AriaComponent,
    DatasetComponent,
    GridComponent,
    LegendComponent,
    MarkAreaComponent,
    MarkLineComponent,
    MarkPointComponent,
    TooltipComponent,
} from "echarts/components";
import { LabelLayout } from "echarts/features";
import { CanvasRenderer } from "echarts/renderers";
import type { EChartsOption, ECharts } from "echarts";
import { useTheme } from "@/lib/theme";
import { COLOUR_RE, darkColour, darkShadow } from "@/lib/darkColor.mjs";

echarts.use([
    BarChart,
    LineChart,
    PieChart,
    AriaComponent,
    DatasetComponent,
    GridComponent,
    LegendComponent,
    MarkAreaComponent,
    MarkLineComponent,
    MarkPointComponent,
    TooltipComponent,
    LabelLayout,
    CanvasRenderer,
]);

// Charts draw on canvas, where the dark-mode CSS variables can't reach, so in
// dark mode every colour in the option (and in tooltip HTML the formatters
// return) is swapped for its dark twin from the same palette as the CSS.
function darkenText(text: string) {
    // Shadows stay black; everything else gets its dark twin.
    return text
        .split(/(box-shadow:[^;"]*)/)
        .map((part) =>
            part.startsWith("box-shadow:")
                ? part.replace(COLOUR_RE, darkShadow)
                : part.replace(COLOUR_RE, darkColour),
        )
        .join("");
}

function darkenOption(value: unknown, key = ""): unknown {
    if (typeof value === "string") {
        return key === "shadowColor" ? value.replace(COLOUR_RE, darkShadow) : darkenText(value);
    }
    if (typeof value === "function") {
        const fn = value as (...args: unknown[]) => unknown;
        return (...args: unknown[]) => darkenOption(fn(...args));
    }
    if (Array.isArray(value)) return value.map((v) => darkenOption(v, key));
    if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value)) out[k] = darkenOption(v, k);
        return out;
    }
    return value;
}

// ECharts' own defaults (axis labels, legend text) are dark grey; in dark
// mode they need to be light when a chart doesn't set its own.
const DARK_TEXT = "#a7acb8";

type EChartProps = {
    option: EChartsOption;
    onEvents?: Record<string, (params: any) => void>;
};

export default function EChart({ option, onEvents }: EChartProps) {
    const ref = useRef<HTMLDivElement>(null);
    const chartRef = useRef<ECharts | null>(null);
    const { theme } = useTheme();

    const themedOption = useMemo<EChartsOption>(() => {
        if (theme !== "dark") return option;
        const dark = darkenOption(option) as EChartsOption;
        const withText = <T,>(part: T): T =>
            (Array.isArray(part)
                ? part.map((p) => ({ ...p, textStyle: { color: DARK_TEXT, ...(p?.textStyle ?? {}) } }))
                : part
                  ? { ...part, textStyle: { color: DARK_TEXT, ...((part as { textStyle?: object }).textStyle ?? {}) } }
                  : part) as T;
        return {
            ...dark,
            textStyle: { color: DARK_TEXT, ...((dark.textStyle as object) ?? {}) },
            ...(dark.legend ? { legend: withText(dark.legend) } : {}),
        };
    }, [option, theme]);

    useEffect(() => {
        if (!ref.current) return;

        if (!chartRef.current) {
            chartRef.current = echarts.init(ref.current);
        }

        const frame = window.requestAnimationFrame(() => {
            chartRef.current?.setOption(themedOption, true);
            chartRef.current?.resize();
        });

        // Redraw whenever the chart's own box changes size (card width, layout
        // breakpoints), not just when the window resizes. Without this the
        // canvas keeps its old size and gets clipped or stretched.
        const resize = () => chartRef.current?.resize();
        const observer =
            typeof ResizeObserver !== "undefined"
                ? new ResizeObserver(() => resize())
                : null;
        observer?.observe(ref.current);
        window.addEventListener("resize", resize);

        return () => {
            window.cancelAnimationFrame(frame);
            observer?.disconnect();
            window.removeEventListener("resize", resize);
        };
    }, [themedOption]);

    useEffect(() => {
        const chart = chartRef.current;
        if (!chart || !onEvents) return;

        Object.entries(onEvents).forEach(([eventName, handler]) => {
            chart.off(eventName);
            chart.on(eventName, handler);
        });

        return () => {
            Object.keys(onEvents).forEach((eventName) => {
                chart.off(eventName);
            });
        };
    }, [onEvents]);

    useEffect(() => {
        return () => {
            chartRef.current?.dispose();
            chartRef.current = null;
        };
    }, []);

    return <div ref={ref} style={{ width: "100%", height: "100%" }} />;
}