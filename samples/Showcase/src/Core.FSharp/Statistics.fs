module Contoso.Showcase.FSharp.Statistics

open System

/// Area of a shape: pattern matching on the union of Types.fs (compiled before this file).
let area shape =
    match shape with
    | Circle radius -> Math.PI * radius * radius
    | Rectangle (width, height) -> width * height
    | Triangle (a, b, c) ->
        let s = (a + b + c) / 2.0
        sqrt (s * (s - a) * (s - b) * (s - c))

/// Median of the values; None for an empty sequence.
let median (values: seq<float>) =
    let sorted = values |> Seq.sort |> Seq.toArray
    match sorted.Length with
    | 0 -> None
    | n when n % 2 = 1 -> Some sorted.[n / 2]
    | n -> Some((sorted.[n / 2 - 1] + sorted.[n / 2]) / 2.0)

/// The median for C# callers, which do not use options: NaN for an empty sequence.
let medianOrNaN values =
    median values |> Option.defaultValue nan

/// The largest measurement, by value.
let largest (measurements: Measurement list) =
    measurements |> List.maxBy (fun m -> m.Value)
