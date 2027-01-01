Imports System
Imports System.Globalization

''' <summary>Formatting written in Visual Basic, used by the C# application.</summary>
Public Module Formatting
    ''' <summary>A percentage with the invariant culture.</summary>
    Public Function Percent(value As Double) As String
        Return value.ToString("P1", CultureInfo.InvariantCulture)
    End Function

    ''' <summary>A Select Case with ranges, specific to Visual Basic.</summary>
    Public Function Grade(score As Integer) As String
        Select Case score
            Case Is < 0, Is > 100
                Throw New ArgumentOutOfRangeException(NameOf(score))
            Case 90 To 100
                Return "A"
            Case 75 To 89
                Return "B"
            Case Else
                Return "C"
        End Select
    End Function
End Module
