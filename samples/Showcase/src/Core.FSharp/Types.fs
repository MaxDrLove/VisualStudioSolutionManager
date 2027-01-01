namespace Contoso.Showcase.FSharp

/// A discriminated union.
type Shape =
    | Circle of radius: float
    | Rectangle of width: float * height: float
    | Triangle of a: float * b: float * c: float

/// A record with structural equality.
type Measurement = { Name: string; Value: float }
