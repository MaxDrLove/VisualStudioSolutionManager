using System.Windows;

namespace Contoso.Showcase.Wpf;

public partial class MainWindow : Window
{
    public MainWindow() => InitializeComponent();

    private void OnAdd(object sender, RoutedEventArgs e)
    {
        try
        {
            Sum.Text = int.TryParse(LeftOperand.Text, out var a) && int.TryParse(RightOperand.Text, out var b)
                ? Calculator.Add(a, b).ToString()
                : "?";
        }
        catch (OverflowException)
        {
            Sum.Text = "overflow";
        }
    }
}
