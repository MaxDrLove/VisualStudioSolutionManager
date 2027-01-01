namespace System.Runtime.CompilerServices;

// Polyfill for netstandard2.0, which lacks this type: records and init accessors need it.
internal static class IsExternalInit
{
}
