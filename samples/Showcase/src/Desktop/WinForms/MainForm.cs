namespace Contoso.Showcase.WinForms;

public partial class MainForm : Form
{
    public MainForm()
    {
        InitializeComponent();
    }

    private void OnAdd(object? sender, EventArgs e)
    {
        try
        {
            result.Text = int.TryParse(left.Text, out var a) && int.TryParse(right.Text, out var b)
                ? Calculator.Add(a, b).ToString()
                : "?";
        }
        catch (OverflowException)
        {
            result.Text = "overflow";
        }
    }
}
