# Getting the data off the old SIS PC

The old PC will not power on, but the data on its drive is almost certainly fine.
You do not need the PC to work: take the drive out and read it from your laptop.

## What you need

- A **SATA-to-USB adapter** (RM20–40 at any computer shop). If the drive is the big
  3.5" kind, get one that comes with its own power plug.
- If your laptop only has USB-C, a small USB-A to USB-C converter.
- Dennis's OK to open the PC (it's their hardware and data).

## Steps

1. Unplug the PC. Open the side panel (two screws at the back).
2. Unplug the two flat cables from the drive and unscrew it from its bay.
3. Plug the drive into the adapter, and the adapter into your laptop.
   It shows up in File Explorer as a new drive, for example `E:`.
   - If Windows offers to **format** it, press **Cancel**. Formatting wipes it.
   - If it asks for a **BitLocker** key, stop and ask Dennis who set the PC up.
4. **Make a backup first.** Copy the POS software's folder (look in `C:\`, `Program Files`,
   `Program Files (x86)` and `ProgramData` for a folder named after SIS or the POS)
   to a folder on your laptop, for example `C:\marvel_backup`.
5. Install Python if you don't have it (python.org, tick "Add to PATH"), then in
   PowerShell:

   ```
   python -m pip install access-parser dbfread openpyxl
   python sis_export.py E:\ C:\marvel_sis_export
   ```

6. Open `C:\marvel_sis_export\structure_summary.txt`. It lists the tables and their
   column names, but no customer details. Send that file to Claude to map the import.
7. Keep `C:\marvel_sis_export\tables` private. It has customer names and phone numbers.
   Don't put it in WhatsApp or any group chat.

## Then

Once the columns are mapped, the data goes in through the app's **Import old data**
screen (owner only). It checks every row first and saves nothing until you press Import.
