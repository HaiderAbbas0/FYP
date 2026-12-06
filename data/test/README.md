# Test PCAP folder

Put the CICIoMT2024 **test** captures here, with their original file names, e.g.

```
Benign_test.pcap                     <- required: used for the benign baseline windows
TCP_IP-DDoS-SYN_test.pcap
TCP_IP-DoS-UDP_test.pcap
MQTT-DDoS-Connect_Flood_test.pcap
...
```

The Simulation page lists every `.pcap` / `.pcapng` / `.cap` file in this folder.
The expected (ground-truth) label is read from the file name using the same rules
as the training notebook, so keep the original names.

Large captures are fine: a run only reads the first N packets you choose on the page.
These files are ignored by git (see `.gitignore`) so they never get pushed.

To use a different folder, set `IDS_PCAP_DIR` to its absolute path before starting the backend.
