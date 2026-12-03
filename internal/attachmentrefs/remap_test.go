package attachmentrefs

import "testing"

func TestRemapLinkDestinationsMarkdownAware(t *testing.T) {
	old := "11111111-1111-4111-8111-111111111111"
	fresh := "22222222-2222-4222-8222-222222222222"
	body := "[file](/attachments/" + old + ")\n\n`/attachments/" + old + "`\n\n" +
		"![image](/attachments/" + old + ")\n\n[absolute](https://old.example/attachments/" + old + ")"
	got, err := RemapLinkDestinations(body, map[string]string{old: fresh})
	if err != nil {
		t.Fatal(err)
	}
	want := "[file](/attachments/" + fresh + ")\n\n`/attachments/" + old + "`\n\n" +
		"![image](/attachments/" + old + ")\n\n[absolute](https://old.example/attachments/" + old + ")"
	if got != want {
		t.Fatalf("got %q want %q", got, want)
	}
}

func TestRemapReferenceLink(t *testing.T) {
	old := "11111111-1111-4111-8111-111111111111"
	fresh := "22222222-2222-4222-8222-222222222222"
	body := "[file][download]\n\n[download]: /attachments/" + old
	got, err := RemapLinkDestinations(body, map[string]string{old: fresh})
	if err != nil {
		t.Fatal(err)
	}
	if got != "[file][download]\n\n[download]: /attachments/"+fresh {
		t.Fatalf("got %q", got)
	}
}
