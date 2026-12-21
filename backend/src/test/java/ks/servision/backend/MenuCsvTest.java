package ks.servision.backend;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.Test;

/** The menu CSV reader: RFC 4180 parsing, price and flag rules, and the line and column of every error. */
class MenuCsvTest {
    static final String HEAD = "category,name_sq,name_en,price,vat,available\n";

    static MenuCsv.Parsed parse(String text) {
        return MenuCsv.parse(text);
    }

    /** Line and column only: the wording is for people. */
    static List<String> where(MenuCsv.Parsed p) {
        return p.errors().stream().map(e -> e.line() + ":" + e.column()).toList();
    }

    static long price(String raw) {
        MenuCsv.Parsed p = parse(HEAD + "Kafe,Makiato,,\"" + raw + "\",E,true\n");
        assertTrue(p.errors().isEmpty(), raw + " " + p.errors());
        return p.items().get(0).priceE4();
    }

    @Test
    void pricesAcceptCommaPointAndWholeNumbersExactly() {
        assertEquals(15000, price("1,50"));
        assertEquals(15000, price("1.50"));
        assertEquals(10000, price("1"));
        assertEquals(5000, price("0,5"));
        assertEquals(12345, price("1,2345"));
        assertEquals(1, price("0.0001"));
        assertEquals(0, price("0"));
        assertEquals(MenuAdmin.MAX_PRICE_E4, price("10000"));
    }

    @Test
    void badPricesAreReportedOnThePriceColumn() {
        for (String bad : List.of("-1,50", "-0", "1,23456", "1.00001", "abc", "1,2,3", "1.234,50", "", "1.", ".5", "1 EUR",
                "10000,01", "99999999999999999999")) {
            MenuCsv.Parsed p = parse(HEAD + "Kafe,Makiato,,\"" + bad + "\",E,true\n");
            assertEquals(List.of("2:price"), where(p), "[" + bad + "]");
            assertTrue(p.items().isEmpty());
        }
        assertTrue(parse(HEAD + "Kafe,Makiato,,-1,E,true").errors().get(0).message().contains("negative"));
        assertTrue(parse(HEAD + "Kafe,Makiato,,1.23456,E,true").errors().get(0).message().contains("4 decimals"));
    }

    @Test
    void vatAndAvailableFlags() {
        MenuCsv.Parsed p = parse(HEAD
                + "K,a,,1,A,true\nK,b,,1,c,false\nK,c,,1,D,1\nK,d,,1,E,0\nK,e,,1,E,po\nK,f,,1,E,JO\nK,g,,1,E,\n");
        assertTrue(p.errors().isEmpty(), String.valueOf(p.errors()));
        assertEquals(List.of("A", "C", "D", "E", "E", "E", "E"), p.items().stream().map(MenuCsv.Item::vat).toList());
        assertEquals(List.of(true, false, true, false, true, false, true), p.items().stream().map(MenuCsv.Item::available).toList());
        assertEquals(List.of("3:vat", "4:available"), where(parse(HEAD + "K,a,,1,E,true\nK,b,,1,B,true\nK,c,,1,E,maybe\n")));
        assertEquals(List.of("2:vat"), where(parse(HEAD + "K,a,,1,,true\n")));
    }

    @Test
    void quotedFieldsKeepCommasQuotesAndLineBreaks() {
        MenuCsv.Parsed p = parse(HEAD + "\"Kafe, e nxehtë\",\"Makiato \"\"e madhe\"\"\",\"Big, hot\",\"1,50\",E,true\r\n");
        assertTrue(p.errors().isEmpty(), String.valueOf(p.errors()));
        MenuCsv.Item i = p.items().get(0);
        assertEquals("Kafe, e nxehtë", i.category());
        assertEquals("Makiato \"e madhe\"", i.nameSq());
        assertEquals("Big, hot", i.nameEn());
        assertEquals(15000, i.priceE4());
    }

    @Test
    void lineNumbersArePhysicalEvenAfterAMultiLineQuotedField() {
        MenuCsv.Parsed p = parse(HEAD
                + "Kafe,\"two\nlines\",,1,E,true\n"   // lines 2-3
                + "\n"                                 // line 4, blank
                + "Kafe,Bad,,1,Z,true\n");            // line 5
        assertEquals(List.of("5:vat"), where(p));
        assertEquals(2, p.rows(), "blank lines are not rows");
    }

    @Test
    void crlfCrAndBomAreAccepted() {
        for (String eol : List.of("\r\n", "\n", "\r")) {
            MenuCsv.Parsed p = parse("﻿category,name_sq,price,vat" + eol + "K,a,1,E" + eol + "K,b,2,E");
            assertTrue(p.errors().isEmpty(), String.valueOf(p.errors()));
            assertEquals(2, p.items().size());
        }
        byte[] bytes = ("﻿category,name_sq,price,vat\nK,Çaj,1,E\n").getBytes(StandardCharsets.UTF_8);
        assertEquals("category,name_sq,price,vat\nK,Çaj,1,E\n", MenuCsv.decode(bytes));
        assertNull(MenuCsv.decode(new byte[] {'a', (byte) 0xC3, 0x28}), "not UTF-8");
    }

    @Test
    void headerIsRequiredCaseInsensitiveAndOrderFree() {
        MenuCsv.Parsed p = parse(" PRICE ,Vat,name_sq,Category\n1,E,Makiato,Kafe\n");
        assertTrue(p.errors().isEmpty(), String.valueOf(p.errors()));
        assertEquals("Makiato", p.items().get(0).nameSq());
        assertEquals(List.of("1:price", "1:vat"), where(parse("category,name_sq\nK,a\n")));
        assertEquals(List.of("1:name_eng"), where(parse("category,name_sq,price,vat,name_eng\nK,a,1,E,x\n")));
        assertEquals(List.of("1:price"), where(parse("category,name_sq,price,vat,price\nK,a,1,E,2\n")));
        assertEquals(List.of("1:null"), where(parse("")));
        assertEquals(List.of("1:null"), where(parse("\n\n")));
    }

    @Test
    void rowsWithTheWrongNumberOfColumnsAreOneErrorForTheRow() {
        // an unquoted decimal comma splits the row
        MenuCsv.Parsed p = parse(HEAD + "Kafe,Makiato,,1,50,E,true\nKafe,Short\n");
        assertEquals(List.of("2:null", "3:null"), where(p));
        assertTrue(p.errors().get(0).message().contains("expected 6 columns but found 7"));
    }

    @Test
    void anUnclosedQuoteIsReportedAtItsOwnLine() {
        MenuCsv.Parsed p = parse(HEAD + "Kafe,Makiato,,1,E,true\nKafe,\"oops,,1,E,true\n");
        assertEquals(List.of("3:null"), where(p));
    }

    @Test
    void requiredTextAndLengths() {
        assertEquals(List.of("2:category", "2:name_sq"), where(parse(HEAD + " , ,,1,E,true\n")));
        assertEquals(List.of("2:name_sq"), where(parse(HEAD + "K," + "x".repeat(81) + ",,1,E,true\n")));
        assertEquals(List.of("2:name_en"), where(parse(HEAD + "K,a," + "x".repeat(81) + ",1,E,true\n")));
        assertNull(parse("category,name_sq,price,vat\nK,a,1,E\n").items().get(0).nameEn(), "no name_en column");
    }

    @Test
    void oneRowCanHaveSeveralErrorsAndTheReportIsCapped() {
        assertEquals(List.of("2:price", "2:vat", "2:available"), where(parse(HEAD + "K,a,,-1,Z,maybe\n")));
        StringBuilder many = new StringBuilder(HEAD);
        for (int i = 0; i < 150; i++) many.append("K,a,,1,Z,true\n");
        MenuCsv.Parsed p = parse(many.toString());
        assertEquals(MenuCsv.MAX_ERRORS, p.errors().size());
        assertTrue(p.errorsTruncated());
        assertEquals(150, p.rows());
    }

    @Test
    void aSemicolonFileKeepsItsUnquotedDecimalCommas() {
        // Excel in sq-AL, de or it: ';' separators, "1,50" prices, CRLF and a BOM
        String text = "\uFEFFcategory;name_sq;name_en;price;vat;available\r\n"
                + "Kafe;Makiato;Macchiato;1,50;E;po\r\n"
                + "Pije;\"Uje; me gaz\";;0,8;D;jo\r\n"
                + "Pije;Cola;;2.25;E;\r\n";
        assertEquals(';', MenuCsv.delimiter(text.substring(1)));
        MenuCsv.Parsed p = parse(text);
        assertTrue(p.errors().isEmpty(), String.valueOf(p.errors()));
        assertEquals(List.of(15000L, 8000L, 22500L), p.items().stream().map(MenuCsv.Item::priceE4).toList());
        assertEquals("Uje; me gaz", p.items().get(1).nameSq());
        assertEquals("Macchiato", p.items().get(0).nameEn());
        assertEquals(List.of(true, false, true), p.items().stream().map(MenuCsv.Item::available).toList());
        // errors still carry line and column
        assertEquals(List.of("2:price", "3:vat"), where(parse("category;name_sq;price;vat\nK;a;-1,50;E\nK;b;1,50;Q\n")));
    }

    @Test
    void theHeaderDecidesTheSeparator() {
        assertEquals(',', MenuCsv.delimiter("category,name_sq,price,vat\nK;a;1;E"));
        assertEquals(';', MenuCsv.delimiter("category;name_sq;price;vat\nK,a,1,E"));
        assertEquals(',', MenuCsv.delimiter("category,name_sq;x,price,vat\n"), "both outside quotes: comma");
        assertEquals(';', MenuCsv.delimiter("\"category, x\";name_sq;price;vat\n"), "a comma inside quotes does not count");
        assertEquals(',', MenuCsv.delimiter("\"a;b\",c\n"));
        assertEquals(',', MenuCsv.delimiter(""));
        // a comma file whose data has semicolons is still a comma file
        MenuCsv.Parsed p = parse("category,name_sq,price,vat\nK,a;b,1,E\n");
        assertEquals("a;b", p.items().get(0).nameSq());
    }

    @Test
    void anUnquotedDecimalCommaInACommaFileSaysHowToFixIt() {
        MenuCsv.Parsed p = parse("category,name_sq,price,vat\nKafe,Makiato,1,50,E\n");
        assertEquals(List.of("2:null"), where(p));
        String message = p.errors().get(0).message();
        assertTrue(message.contains("expected 4 columns but found 5"), message);
        assertTrue(message.contains("\"1,50\"") && message.contains("';'"), message);
        assertFalse(parse("category,name_sq,price,vat\nKafe,Makiato\n").errors().get(0).message().contains("quotes"));
    }

    @Test
    void theSameDishTwiceInOneFileIsAnErrorOnTheLaterLine() {
        MenuCsv.Parsed p = parse("category,name_sq,price,vat\nKafe,Makiato,1,E\nPije,Makiato,1,E\n kafe ,MAKIATO,2,E\nKafe,Espresso,1,E\n");
        assertEquals(List.of("4:name_sq"), where(p));
        assertTrue(p.errors().get(0).message().contains("line 2"), p.errors().get(0).message());
        assertTrue(p.items().isEmpty());
    }
}
