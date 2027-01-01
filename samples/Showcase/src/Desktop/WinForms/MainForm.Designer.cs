#nullable disable

namespace Contoso.Showcase.WinForms;

partial class MainForm
{
    /// <summary>
    ///  Required designer variable.
    /// </summary>
    private System.ComponentModel.IContainer components = null;

    /// <summary>
    ///  Clean up any resources being used.
    /// </summary>
    /// <param name="disposing">true if managed resources should be disposed; otherwise, false.</param>
    protected override void Dispose(bool disposing)
    {
        if (disposing && (components != null))
        {
            components.Dispose();
        }
        base.Dispose(disposing);
    }

    #region Windows Form Designer generated code

    /// <summary>
    ///  Required method for Designer support - do not modify
    ///  the contents of this method with the code editor.
    /// </summary>
    private void InitializeComponent()
    {
        left = new TextBox();
        right = new TextBox();
        add = new Button();
        result = new Label();
        SuspendLayout();
        // 
        // left
        // 
        left.Location = new Point(12, 12);
        left.Name = "left";
        left.Size = new Size(80, 23);
        left.TabIndex = 0;
        left.Text = "2";
        // 
        // right
        // 
        right.Location = new Point(98, 12);
        right.Name = "right";
        right.Size = new Size(80, 23);
        right.TabIndex = 1;
        right.Text = "3";
        // 
        // add
        // 
        add.Location = new Point(184, 11);
        add.Name = "add";
        add.Size = new Size(75, 25);
        add.TabIndex = 2;
        add.Text = "=";
        add.UseVisualStyleBackColor = true;
        add.Click += OnAdd;
        // 
        // result
        // 
        result.AutoSize = true;
        result.Location = new Point(265, 16);
        result.Name = "result";
        result.Size = new Size(0, 15);
        result.TabIndex = 3;
        // 
        // MainForm
        // 
        AcceptButton = add;
        AutoScaleDimensions = new SizeF(7F, 15F);
        AutoScaleMode = AutoScaleMode.Font;
        ClientSize = new Size(384, 49);
        Controls.Add(result);
        Controls.Add(add);
        Controls.Add(right);
        Controls.Add(left);
        Name = "MainForm";
        Text = "Showcase";
        ResumeLayout(false);
        PerformLayout();
    }

    #endregion

    private TextBox left;
    private TextBox right;
    private Button add;
    private Label result;
}
